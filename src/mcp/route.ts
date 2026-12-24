/**
 * /mcp - Streamable HTTP, stateless.
 *
 * Every request carries its own bearer token, and the server instance is built per
 * request. That is what lets this run on a serverless host where two consecutive
 * calls may land on different instances: there is no session state to lose.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import type { Database } from '../db/database.ts';
import { resolveToken } from '../services/auth.ts';
import { buildMcpServer } from './server.ts';

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function headerValue(value: string | string[] | undefined): string | undefined {
  if (!value) return undefined;
  return Array.isArray(value) ? value.join(', ') : value;
}

async function toWebRequest(req: IncomingMessage, url: string): Promise<Request> {
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    const single = headerValue(value);
    if (single) headers.set(key, single);
  }
  const method = req.method ?? 'GET';
  const body = method === 'GET' || method === 'HEAD' ? undefined : await readBody(req);
  const payload = body && body.length > 0 ? new Uint8Array(body) : undefined;
  return new Request(url, { method, headers, body: payload });
}

async function writeWebResponse(res: ServerResponse, response: Response): Promise<void> {
  const headers: Record<string, string> = {};
  response.headers.forEach((value, key) => {
    if (key.toLowerCase() === 'set-cookie') return;
    headers[key] = value;
  });
  res.writeHead(response.status, headers);
  if (!response.body) {
    res.end();
    return;
  }
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    res.write(Buffer.from(value));
  }
  res.end();
}

function jsonRpcError(res: ServerResponse, status: number, message: string): void {
  const payload = JSON.stringify({ jsonrpc: '2.0', error: { code: -32001, message }, id: null });
  res.writeHead(status, {
    'content-type': 'application/json',
    'www-authenticate': 'Bearer realm="twiggy-genie"',
  });
  res.end(payload);
}

export async function handleMcpRequest(req: IncomingMessage, res: ServerResponse, db: Database): Promise<void> {
  const auth = req.headers.authorization;
  const token = auth && /^Bearer\s+(.+)$/i.test(auth) ? /^Bearer\s+(.+)$/i.exec(auth)![1].trim() : null;

  if (!token) {
    jsonRpcError(res, 401, 'Missing bearer token. POST /api/eval/token to get one.');
    return;
  }

  const user = await resolveToken(db, token);
  if (!user) {
    jsonRpcError(res, 401, 'That token is not valid or has expired.');
    return;
  }

  if (req.method !== 'POST' && req.method !== 'GET' && req.method !== 'DELETE') {
    res.writeHead(405, { allow: 'POST, GET, DELETE' });
    res.end();
    return;
  }

  const host = req.headers.host ?? 'localhost';
  const url = `https://${host}${req.url ?? '/mcp'}`;

  const server = buildMcpServer(db, user);
  const transport = new WebStandardStreamableHTTPServerTransport({
    // No session id: stateless mode, one request in, one response out.
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });

  await server.connect(transport);

  try {
    const request = await toWebRequest(req, url);
    const response = await transport.handleRequest(request);
    await writeWebResponse(res, response);
  } finally {
    await server.close();
  }
}
