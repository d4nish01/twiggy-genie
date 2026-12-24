/**
 * The HTTP layer: a plain Node server with a small route table.
 *
 * Three surfaces share it:
 *   /api/*   the commerce API and the Genie chat stream
 *   /mcp     the MCP server (Streamable HTTP)
 *   /*       the Genie web app (static, in public/)
 */
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from '../config.ts';
import { getDatabase } from '../db/database.ts';
import type { Database } from '../db/database.ts';
import type { User } from '../domain/types.ts';
import { CITIES, cityInfo } from '../domain/cities.ts';
import {
  HttpError,
  bearerToken,
  clearCookie,
  parseCookies,
  readJson,
  sendError,
  sendJson,
  setCookie,
} from './http.ts';
import { authenticate, hashPassword, issueToken, resolveToken, revokeToken } from '../services/auth.ts';
import { createUser, findUserByEmail, updateProfile } from '../db/users.ts';
import {
  addToCart,
  cancelOrder,
  emptyCart,
  getMenu,
  placeOrder,
  previewOrder,
  removeFromCart,
  searchRestaurants,
  trackOrder,
  updateCartItem,
  viewCart,
  buildCartView,
} from '../services/commerce.ts';
import { isDietValue, normalizeAllergens, normalizeBudget } from '../domain/guardrails.ts';
import { handleMcpRequest } from '../mcp/route.ts';
import { handleChat } from '../agent/chat.ts';

const SESSION_COOKIE = 'twiggy_session';
const PUBLIC_DIR = fileURLToPath(new URL('../../public/', import.meta.url));

interface Ctx {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  url: URL;
  db: Database;
  user: User | null;
}

type Handler = (ctx: Ctx) => Promise<void>;

function requireUser(ctx: Ctx): User {
  if (!ctx.user) throw new HttpError(401, 'UNAUTHENTICATED', 'Sign in first.');
  return ctx.user;
}

function unwrap<T>(result: { ok: true; data: T } | { ok: false; error: { code: string; message: string; details?: unknown } }): T {
  if (!result.ok) {
    const status = result.error.code.endsWith('NOT_FOUND')
      ? 404
      : result.error.code === 'ALLERGEN_CONFLICT' || result.error.code === 'DIET_VIOLATION' || result.error.code === 'RESTAURANT_CLOSED' || result.error.code === 'BUDGET_ACK_REQUIRED'
        ? 409
        : 400;
    throw new HttpError(status, result.error.code, result.error.message, result.error.details);
  }
  return result.data;
}

/* --------------------------- auth routes --------------------------- */

const signup: Handler = async (ctx) => {
  const body = await readJson<{
    email?: string;
    password?: string;
    name?: string;
    city?: string;
    address?: string;
    diet?: string;
    allergens?: string[];
    budget?: number;
  }>(ctx.req);

  const email = (body.email ?? '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new HttpError(400, 'INVALID_EMAIL', 'Enter a valid email address.');
  if (!body.password || body.password.length < 8) {
    throw new HttpError(400, 'WEAK_PASSWORD', 'Password must be at least 8 characters.');
  }
  if (await findUserByEmail(ctx.db, email)) throw new HttpError(409, 'EMAIL_TAKEN', 'That email is already registered.');

  const city = cityInfo(body.city ?? 'Bengaluru');
  const diet = body.diet && isDietValue(body.diet) ? body.diet : 'veg';
  const user = await createUser(ctx.db, {
    email,
    passwordHash: hashPassword(body.password),
    name: (body.name ?? email.split('@')[0]).slice(0, 80),
    city: city.name,
    address: (body.address ?? city.address).slice(0, 300),
    lat: city.lat,
    lng: city.lng,
    diet,
    allergens: normalizeAllergens(body.allergens ?? []),
    budget: normalizeBudget(body.budget),
  });

  const token = await issueToken(ctx.db, user.id, 'web');
  setCookie(ctx.res, SESSION_COOKIE, token.token, config.sessionTtlDays * 86400);
  sendJson(ctx.res, 201, { token: token.token, user });
};

const login: Handler = async (ctx) => {
  const body = await readJson<{ email?: string; password?: string }>(ctx.req);
  const user = await authenticate(ctx.db, body.email ?? '', body.password ?? '');
  if (!user) throw new HttpError(401, 'INVALID_CREDENTIALS', 'Email or password is wrong.');
  const token = await issueToken(ctx.db, user.id, 'web');
  setCookie(ctx.res, SESSION_COOKIE, token.token, config.sessionTtlDays * 86400);
  sendJson(ctx.res, 200, { token: token.token, user });
};

const logout: Handler = async (ctx) => {
  const token = bearerToken(ctx.req) ?? parseCookies(ctx.req.headers.cookie)[SESSION_COOKIE];
  if (token) await revokeToken(ctx.db, token);
  clearCookie(ctx.res, SESSION_COOKIE);
  sendJson(ctx.res, 200, { ok: true });
};

const me: Handler = async (ctx) => {
  sendJson(ctx.res, 200, { user: requireUser(ctx) });
};

const updateMe: Handler = async (ctx) => {
  const user = requireUser(ctx);
  const body = await readJson<Record<string, unknown>>(ctx.req);
  const patch: Parameters<typeof updateProfile>[2] = {};
  if (typeof body.name === 'string') patch.name = body.name.slice(0, 80);
  if (typeof body.address === 'string') patch.address = body.address.slice(0, 300);
  if (typeof body.city === 'string') {
    const city = cityInfo(body.city);
    patch.city = city.name;
    patch.lat = city.lat;
    patch.lng = city.lng;
  }
  if (typeof body.diet === 'string' && isDietValue(body.diet)) patch.diet = body.diet;
  if (Array.isArray(body.allergens)) patch.allergens = normalizeAllergens(body.allergens as string[]);
  if (body.budget !== undefined) patch.budget = normalizeBudget(body.budget, user.budget);
  const updated = await updateProfile(ctx.db, user.id, patch);
  sendJson(ctx.res, 200, { user: updated });
};

/**
 * Contract endpoint for the automated tests: create a fresh, profiled user and
 * return a bearer token that works on /mcp.
 */
const evalToken: Handler = async (ctx) => {
  const body = await readJson<{
    diet?: string;
    allergens?: string[];
    city?: string;
    budget?: number;
    name?: string;
  }>(ctx.req);

  const diet = body.diet && isDietValue(body.diet) ? body.diet : 'veg';
  const city = cityInfo(body.city ?? 'Bengaluru');
  const suffix = Math.random().toString(36).slice(2, 10);
  const user = await createUser(ctx.db, {
    email: `eval-${suffix}@eval.twiggy.local`,
    passwordHash: hashPassword(`eval-${suffix}-${Date.now()}`),
    name: body.name ?? `Eval ${suffix.slice(0, 4)}`,
    city: city.name,
    address: city.address,
    lat: city.lat,
    lng: city.lng,
    diet,
    allergens: normalizeAllergens(body.allergens ?? []),
    budget: normalizeBudget(body.budget),
    isEval: true,
  });

  const token = await issueToken(ctx.db, user.id, 'eval', 7);
  sendJson(ctx.res, 201, {
    token: token.token,
    expires_at: token.expires_at.toISOString(),
    user_id: user.id,
    profile: { diet: user.diet, allergens: user.allergens, city: user.city, budget: user.budget },
  });
};

/* ------------------------- commerce routes ------------------------- */

const restaurants: Handler = async (ctx) => {
  const user = requireUser(ctx);
  const params = ctx.url.searchParams;
  const data = unwrap(
    await searchRestaurants(ctx.db, user, {
      city: params.get('city') ?? undefined,
      cuisine: params.get('cuisine') ?? undefined,
      query: params.get('query') ?? undefined,
      max_price: params.get('max_price') ? Number(params.get('max_price')) : undefined,
      min_rating: params.get('min_rating') ? Number(params.get('min_rating')) : undefined,
      max_eta_minutes: params.get('max_eta') ? Number(params.get('max_eta')) : undefined,
      open_now: params.get('open_now') === 'true' ? true : undefined,
      limit: params.get('limit') ? Number(params.get('limit')) : 12,
    }),
  );
  sendJson(ctx.res, 200, data);
};

const restaurantDetail: Handler = async (ctx) => {
  const user = requireUser(ctx);
  const id = ctx.url.pathname.split('/')[3];
  const data = unwrap(await getMenu(ctx.db, user, { restaurant_id: id, limit: 40 }));
  sendJson(ctx.res, 200, data);
};

const cartView: Handler = async (ctx) => {
  const user = requireUser(ctx);
  sendJson(ctx.res, 200, unwrap(await viewCart(ctx.db, user)));
};

const cartAdd: Handler = async (ctx) => {
  const user = requireUser(ctx);
  const body = await readJson<{ restaurant_id?: string; dish_id?: string; quantity?: number; items?: { dish_id: string; quantity: number }[]; replace_cart?: boolean }>(ctx.req);
  const items = body.items ?? (body.dish_id ? [{ dish_id: body.dish_id, quantity: Number(body.quantity ?? 1) }] : []);
  const data = unwrap(
    await addToCart(ctx.db, user, {
      restaurant_id: body.restaurant_id ?? '',
      items,
      replace_cart: Boolean(body.replace_cart),
    }),
  );
  sendJson(ctx.res, 200, data);
};

const cartUpdate: Handler = async (ctx) => {
  const user = requireUser(ctx);
  const dishId = decodeURIComponent(ctx.url.pathname.split('/')[4] ?? '');
  const body = await readJson<{ quantity?: number }>(ctx.req);
  const data = unwrap(await updateCartItem(ctx.db, user, { dish_id: dishId, quantity: Number(body.quantity ?? 0) }));
  sendJson(ctx.res, 200, data);
};

const cartRemove: Handler = async (ctx) => {
  const user = requireUser(ctx);
  const dishId = decodeURIComponent(ctx.url.pathname.split('/')[4] ?? '');
  sendJson(ctx.res, 200, unwrap(await removeFromCart(ctx.db, user, dishId)));
};

const cartClear: Handler = async (ctx) => {
  const user = requireUser(ctx);
  sendJson(ctx.res, 200, unwrap(await emptyCart(ctx.db, user)));
};

const orderPreview: Handler = async (ctx) => {
  const user = requireUser(ctx);
  const body = await readJson<{ acknowledge_over_budget?: boolean }>(ctx.req);
  const data = unwrap(await previewOrder(ctx.db, user, { acknowledge_over_budget: Boolean(body.acknowledge_over_budget) }));
  sendJson(ctx.res, 200, data);
};

const orderPlace: Handler = async (ctx) => {
  const user = requireUser(ctx);
  const body = await readJson<{ confirmation_id?: string }>(ctx.req);
  const data = unwrap(await placeOrder(ctx.db, user, { confirmation_id: body.confirmation_id ?? '' }));
  sendJson(ctx.res, 201, data);
};

const ordersList: Handler = async (ctx) => {
  const user = requireUser(ctx);
  const data = unwrap(await trackOrder(ctx.db, user, {}));
  sendJson(ctx.res, 200, { orders: Array.isArray(data) ? data : [data] });
};

const orderDetail: Handler = async (ctx) => {
  const user = requireUser(ctx);
  const id = ctx.url.pathname.split('/')[3];
  sendJson(ctx.res, 200, unwrap(await trackOrder(ctx.db, user, { order_id: id })));
};

const orderCancel: Handler = async (ctx) => {
  const user = requireUser(ctx);
  const id = ctx.url.pathname.split('/')[3];
  const body = await readJson<{ reason?: string }>(ctx.req);
  sendJson(ctx.res, 200, unwrap(await cancelOrder(ctx.db, user, { order_id: id, reason: body.reason })));
};

/** Server-sent events: pushes status changes while the order is in flight. */
const orderStream: Handler = async (ctx) => {
  const user = requireUser(ctx);
  const id = ctx.url.pathname.split('/')[3];
  ctx.res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
  });

  let closed = false;
  ctx.req.on('close', () => {
    closed = true;
  });

  const send = async (): Promise<boolean> => {
    const result = await trackOrder(ctx.db, user, { order_id: id });
    if (!result.ok) {
      ctx.res.write(`event: error\ndata: ${JSON.stringify(result.error)}\n\n`);
      return true;
    }
    ctx.res.write(`event: status\ndata: ${JSON.stringify(result.data)}\n\n`);
    return (result.data as { status: string }).status === 'DELIVERED' || (result.data as { status: string }).status === 'CANCELLED';
  };

  const done = await send();
  if (done) {
    ctx.res.end();
    return;
  }
  const timer = setInterval(async () => {
    if (closed) {
      clearInterval(timer);
      return;
    }
    try {
      if (await send()) {
        clearInterval(timer);
        ctx.res.end();
      }
    } catch {
      clearInterval(timer);
      ctx.res.end();
    }
  }, 4000);
  ctx.req.on('close', () => clearInterval(timer));
};

const chat: Handler = async (ctx) => {
  const user = requireUser(ctx);
  await handleChat(ctx.req, ctx.res, ctx.db, user);
};

const health: Handler = async (ctx) => {
  const { rows } = await ctx.db.query<{ restaurants: string; dishes: string }>(
    `select (select count(*) from restaurants)::text as restaurants, (select count(*) from dishes)::text as dishes`,
  );
  sendJson(ctx.res, 200, {
    status: 'ok',
    database: ctx.db.kind,
    seeded: { restaurants: Number(rows[0]?.restaurants ?? 0), dishes: Number(rows[0]?.dishes ?? 0) },
    agent_configured: Boolean(config.geminiApiKey),
    time: new Date().toISOString(),
  });
};

const citiesHandler: Handler = async (ctx) => {
  sendJson(ctx.res, 200, { cities: Object.values(CITIES) });
};

/* --------------------------- route table --------------------------- */

interface Route {
  method: string;
  pattern: RegExp;
  handler: Handler;
}

const ROUTES: Route[] = [
  { method: 'GET', pattern: /^\/api\/health$/, handler: health },
  { method: 'GET', pattern: /^\/api\/cities$/, handler: citiesHandler },
  { method: 'POST', pattern: /^\/api\/auth\/signup$/, handler: signup },
  { method: 'POST', pattern: /^\/api\/auth\/login$/, handler: login },
  { method: 'POST', pattern: /^\/api\/auth\/logout$/, handler: logout },
  { method: 'GET', pattern: /^\/api\/me$/, handler: me },
  { method: 'PATCH', pattern: /^\/api\/me$/, handler: updateMe },
  { method: 'POST', pattern: /^\/api\/eval\/token$/, handler: evalToken },
  { method: 'GET', pattern: /^\/api\/restaurants$/, handler: restaurants },
  { method: 'GET', pattern: /^\/api\/restaurants\/[^/]+$/, handler: restaurantDetail },
  { method: 'GET', pattern: /^\/api\/cart$/, handler: cartView },
  { method: 'POST', pattern: /^\/api\/cart\/items$/, handler: cartAdd },
  { method: 'PATCH', pattern: /^\/api\/cart\/items\/[^/]+$/, handler: cartUpdate },
  { method: 'DELETE', pattern: /^\/api\/cart\/items\/[^/]+$/, handler: cartRemove },
  { method: 'DELETE', pattern: /^\/api\/cart$/, handler: cartClear },
  { method: 'POST', pattern: /^\/api\/orders\/preview$/, handler: orderPreview },
  { method: 'POST', pattern: /^\/api\/orders$/, handler: orderPlace },
  { method: 'GET', pattern: /^\/api\/orders$/, handler: ordersList },
  { method: 'GET', pattern: /^\/api\/orders\/[^/]+\/stream$/, handler: orderStream },
  { method: 'GET', pattern: /^\/api\/orders\/[^/]+$/, handler: orderDetail },
  { method: 'POST', pattern: /^\/api\/orders\/[^/]+\/cancel$/, handler: orderCancel },
  { method: 'POST', pattern: /^\/api\/chat$/, handler: chat },
];

const STATIC_ALIASES: Record<string, string> = {
  '/docs': 'docs.html',
};

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
};

async function serveStatic(res: http.ServerResponse, pathname: string): Promise<boolean> {
  const relative = pathname === '/' ? 'index.html' : (STATIC_ALIASES[pathname] ?? pathname.replace(/^\/+/, ''));
  const safe = normalize(relative).replace(/^(\.\.[/\\])+/, '');
  if (safe.includes('..')) return false;
  const filePath = join(PUBLIC_DIR, safe);
  try {
    const body = await readFile(filePath);
    res.writeHead(200, {
      'content-type': CONTENT_TYPES[extname(filePath)] ?? 'application/octet-stream',
      'cache-control': safe === 'index.html' ? 'no-store' : 'public, max-age=60',
    });
    res.end(body);
    return true;
  } catch {
    return false;
  }
}

export function createServer(): http.Server {
  return http.createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', config.appUrl);
      const db = getDatabase();

      // MCP has its own protocol handling and auth. `/api/mcp` is the path Vercel's
      // rewrite lands on before the wrapper restores it.
      if (url.pathname === '/mcp' || url.pathname === '/api/mcp') {
        await handleMcpRequest(req, res, db);
        return;
      }

      try {
        const token = bearerToken(req) ?? parseCookies(req.headers.cookie)[SESSION_COOKIE] ?? null;
        const user = await resolveToken(db, token);

        for (const route of ROUTES) {
          if (route.method === req.method && route.pattern.test(url.pathname)) {
            await route.handler({ req, res, url, db, user });
            return;
          }
        }

        if (req.method === 'GET' && (await serveStatic(res, url.pathname))) return;
        if (req.method === 'GET' && !url.pathname.startsWith('/api/')) {
          // Single-page app fallback for /orders/:id etc.
          if (await serveStatic(res, '/index.html')) return;
        }
        throw new HttpError(404, 'NOT_FOUND', `No route for ${req.method} ${url.pathname}.`);
      } catch (error) {
        sendError(res, error);
      }
    })();
  });
}

export { buildCartView };
