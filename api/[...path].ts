import type { IncomingMessage, ServerResponse } from 'node:http';
import { handle } from '../src/vercel.ts';

export default function handler(req: IncomingMessage, res: ServerResponse): void {
  handle(req, res);
}

export const config = { maxDuration: 60 };
