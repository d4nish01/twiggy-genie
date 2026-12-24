/**
 * The Vercel entry point is a thin wrapper, so it gets its own test: if this passes,
 * the serverless function and the long-running server behave the same.
 */
import { test, beforeAll, afterAll } from './harness.ts';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { setupServerDatabase } from './server-fixture.ts';

let server: Server;
let base = '';

beforeAll(async () => {
  await setupServerDatabase();
  const { handle } = await import('../src/vercel.ts');
  const { createServer } = await import('node:http');
  server = createServer((req, res) => handle(req, res));
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const address = server.address();
  base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
});

afterAll(() => {
  server?.closeAllConnections?.();
  server?.close();
});

test('the serverless entry serves the API', async () => {
  const response = await fetch(`${base}/api/health`);
  assert.equal(response.status, 200);
  const body = (await response.json()) as { status: string };
  assert.equal(body.status, 'ok');
});

test('the serverless entry serves the MCP endpoint at the rewritten path', async () => {
  const tokenResponse = await fetch(`${base}/api/eval/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ diet: 'veg', city: 'Pune' }),
  });
  const { token } = (await tokenResponse.json()) as { token: string };

  const list = await fetch(`${base}/api/mcp`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  const body = (await list.json()) as { result?: { tools?: { name: string }[] } };
  assert.equal((body.result?.tools ?? []).length, 8);
});
