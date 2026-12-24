/**
 * Vercel entry point.
 *
 * The app is a plain Node HTTP server, so the serverless function simply hands the
 * request and response objects to it. One server instance is reused for the life of
 * the instance; there is no state in it, so that is safe.
 *
 * Routing on Vercel:
 *   /api/*   -> api/[...path].ts  (the file-system route keeps the real path)
 *   /mcp     -> api/mcp.ts        (one rewrite, and the wrapper restores the path)
 *   /*       -> static files from public/
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer } from './http/server.ts';

let server: ReturnType<typeof createServer> | null = null;

export function handle(req: IncomingMessage, res: ServerResponse): void {
  if (!server) server = createServer();
  server.emit('request', req, res);
}
