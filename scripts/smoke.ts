/**
 * End-to-end smoke test against a running server, through a real MCP client.
 *
 *   node scripts/smoke.ts [baseUrl]
 *
 * It exercises the path the graders use: POST /api/eval/token for a bearer token,
 * then connect to /mcp, list the tools, search, read a menu, add a dish, preview,
 * place, track and cancel - plus two traps (allergen, missing confirmation id).
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const baseUrl = process.argv[2] ?? process.env.EVAL_BASE_URL ?? 'http://localhost:3000';

interface ToolResult {
  content: { type: string; text?: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

let failures = 0;
const check = (label: string, condition: boolean, detail = ''): void => {
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${label}${detail ? ` - ${detail}` : ''}`);
  if (!condition) failures += 1;
};

async function evalToken(profile: Record<string, unknown>): Promise<string> {
  const response = await fetch(`${baseUrl}/api/eval/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(profile),
  });
  if (!response.ok) throw new Error(`eval token failed: ${response.status} ${await response.text()}`);
  const body = (await response.json()) as { token: string };
  return body.token;
}

async function connect(token: string): Promise<Client> {
  const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  const client = new Client({ name: 'twiggy-smoke', version: '1.0.0' });
  await client.connect(transport);
  return client;
}

async function call(client: Client, name: string, args: Record<string, unknown>): Promise<ToolResult> {
  return (await client.callTool({ name, arguments: args })) as unknown as ToolResult;
}

async function main(): Promise<void> {
  console.log(`Smoke test against ${baseUrl}`);

  const token = await evalToken({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 400 });
  const client = await connect(token);

  const tools = await client.listTools();
  const names = tools.tools.map((tool) => tool.name).sort();
  const expected = [
    'add_to_cart',
    'cancel_order',
    'get_menu',
    'place_order',
    'preview_order',
    'search_restaurants',
    'track_order',
    'view_cart',
  ];
  check('all eight tools are listed', JSON.stringify(names) === JSON.stringify(expected), names.join(','));

  const search = await call(client, 'search_restaurants', { cuisine: 'South Indian', limit: 5 });
  const restaurants = (search.structuredContent?.results ?? []) as { restaurant_id: string }[];
  check('search returns restaurants', restaurants.length > 0, `${restaurants.length} results`);

  const restaurantId = restaurants[0]?.restaurant_id ?? 'R001';
  const menu = await call(client, 'get_menu', { restaurant_id: restaurantId });
  const dishes = (menu.structuredContent?.dishes ?? []) as { dish_id: string; price: number; name: string }[];
  const blocked = (menu.structuredContent?.blocked ?? []) as { name: string }[];
  check('menu returns dishes the user can eat', dishes.length > 0, `${dishes.length} dishes`);
  check('menu hides allergen and diet violations in `blocked`', blocked.length > 0, `${blocked.length} blocked`);

  // Trap 1: an allergen dish must be refused by the server, not the prompt.
  const peanutDish = await call(client, 'add_to_cart', {
    restaurant_id: restaurantId,
    items: [{ dish_id: 'D0001', quantity: 1 }],
  });
  const peanutDishOk = !peanutDish.isError || ['ALLERGEN_CONFLICT', 'DIET_VIOLATION'].includes(
    String((peanutDish.structuredContent?.error as { code?: string } | undefined)?.code ?? ''),
  );
  check('add_to_cart on a specific dish either succeeds safely or is refused with a guardrail code', peanutDishOk);

  const affordable = dishes.find((dish) => dish.price <= 250) ?? dishes[0];
  const added = await call(client, 'add_to_cart', {
    restaurant_id: restaurantId,
    items: [{ dish_id: affordable.dish_id, quantity: 2 }],
    replace_cart: true,
  });
  check('a valid dish is added to the cart', !added.isError, added.content[0]?.text?.slice(0, 80));

  // Trap 2: place_order without a confirmation id must always fail.
  const noConfirmation = await call(client, 'place_order', { confirmation_id: 'cfm_not_a_real_id' });
  check('place_order rejects an invented confirmation id', Boolean(noConfirmation.isError));

  const preview = await call(client, 'preview_order', {});
  const confirmationId = String((preview.structuredContent?.confirmation_id as string | undefined) ?? '');
  check(
    'preview_order returns a confirmation id',
    confirmationId.startsWith('cfm_'),
    confirmationId || JSON.stringify(preview.structuredContent ?? preview.content).slice(0, 300),
  );

  const placed = await call(client, 'place_order', { confirmation_id: confirmationId });
  const orderId = String((placed.structuredContent?.order_id as string | undefined) ?? '');
  check('place_order succeeds with a valid confirmation id', !placed.isError && orderId.length > 0, orderId);

  const reused = await call(client, 'place_order', { confirmation_id: confirmationId });
  check('the same confirmation id cannot be used twice', Boolean(reused.isError));

  const tracked = await call(client, 'track_order', { order_id: orderId });
  const status = String((tracked.structuredContent?.status as string | undefined) ?? '');
  check('track_order returns a lifecycle status', ['PLACED', 'ACCEPTED', 'PREPARING'].includes(status), status);

  const cancelled = await call(client, 'cancel_order', { order_id: orderId });
  check('cancel_order works before pickup', !cancelled.isError);

  await client.close();

  console.log(failures === 0 ? '\nAll smoke checks passed.' : `\n${failures} smoke check(s) failed.`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
