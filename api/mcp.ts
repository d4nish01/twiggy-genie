import type { IncomingMessage, ServerResponse } from 'node:http';
import { handle } from '../src/vercel.ts';

/**
 * Vercel routes /mcp here through the rewrite in vercel.json, so the path has to be
 * put back before the app's router sees it.
 */
export default function handler(req: IncomingMessage, res: ServerResponse): void {
  req.url = '/mcp';
  handle(req, res);
}

export const config = { maxDuration: 60 };
