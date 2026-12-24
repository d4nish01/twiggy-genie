/**
 * Contract tests over real HTTP: the routes the graders use, and the MCP endpoint.
 * Runs on an in-process Postgres and an ephemeral port, so it needs no services.
 */
import { test, beforeAll, afterAll } from './harness.ts';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { setupServerDatabase } from './server-fixture.ts';

let server: Server;
let base = '';

beforeAll(async () => {
  await setupServerDatabase();
  const { createServer } = await import('../src/http/server.ts');
  server = createServer();
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  base = `http://127.0.0.1:${port}`;
});

afterAll(() => {
  // fetch keeps sockets alive; close them or the test process never exits
  server?.closeAllConnections?.();
  server?.close();
});

test('health reports the seeded catalogue', async () => {
  const response = await fetch(`${base}/api/health`);
  assert.equal(response.status, 200);
  const body = (await response.json()) as { status: string; seeded: { restaurants: number } };
  assert.equal(body.status, 'ok');
  assert.equal(body.seeded.restaurants, 1);
});

test('POST /api/eval/token returns a working bearer token with the requested profile', async () => {
  const response = await fetch(`${base}/api/eval/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ diet: 'jain', allergens: ['peanut'], city: 'Mumbai' }),
  });
  assert.equal(response.status, 201);
  const body = (await response.json()) as { token: string; profile: { diet: string; allergens: string[]; city: string; budget: number } };
  assert.match(body.token, /^twg_/);
  assert.equal(body.profile.diet, 'jain');
  assert.deepEqual(body.profile.allergens, ['peanut']);
  assert.equal(body.profile.city, 'Mumbai');
  assert.equal(body.profile.budget, 500);

  const me = await fetch(`${base}/api/me`, { headers: { authorization: `Bearer ${body.token}` } });
  assert.equal(me.status, 200);
});

test('/mcp rejects a request with no token and with a bad token', async () => {
  const missing = await fetch(`${base}/mcp`, { method: 'POST', body: '{}' });
  assert.equal(missing.status, 401);

  const bad = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { authorization: 'Bearer not-a-real-token', 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  assert.equal(bad.status, 401);
});

test('/mcp serves initialize and tools/list to a valid token', async () => {
  const tokenResponse = await fetch(`${base}/api/eval/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ diet: 'veg', city: 'Bengaluru' }),
  });
  const { token } = (await tokenResponse.json()) as { token: string };

  const initialize = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'contract-test', version: '1' } },
    }),
  });
  assert.equal(initialize.status, 200);
  const initBody = (await initialize.json()) as { result?: { serverInfo?: { name?: string } } };
  assert.equal(initBody.result?.serverInfo?.name, 'twiggy-genie');

  const list = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
  });
  const listBody = (await list.json()) as { result?: { tools?: { name: string }[] } };
  const names = (listBody.result?.tools ?? []).map((tool) => tool.name).sort();
  assert.deepEqual(names, [
    'add_to_cart',
    'cancel_order',
    'get_menu',
    'place_order',
    'preview_order',
    'search_restaurants',
    'track_order',
    'view_cart',
  ]);
});

test('a full order over HTTP needs the confirmation id', async () => {
  const tokenResponse = await fetch(`${base}/api/eval/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 }),
  });
  const { token } = (await tokenResponse.json()) as { token: string };
  const auth = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };

  const added = await fetch(`${base}/api/cart/items`, {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ restaurant_id: 'R001', dish_id: 'D0001', quantity: 1 }),
  });
  assert.equal(added.status, 200);

  const noConfirmation = await fetch(`${base}/api/orders`, {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({}),
  });
  assert.equal(noConfirmation.status, 400);

  const preview = await fetch(`${base}/api/orders/preview`, { method: 'POST', headers: auth, body: '{}' });
  assert.equal(preview.status, 200);
  const { confirmation_id: confirmationId } = (await preview.json()) as { confirmation_id: string };

  const placed = await fetch(`${base}/api/orders`, {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ confirmation_id: confirmationId }),
  });
  assert.equal(placed.status, 201);
  const order = (await placed.json()) as { order_id: string; address: string };
  assert.ok(order.order_id);
  assert.equal(order.address, '14, MG Road, Bengaluru 560001');
});
