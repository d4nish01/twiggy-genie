/** Entry point: `node src/server.ts` (or `npm start`). */
import { createServer } from './http/server.ts';
import { config } from './config.ts';

const server = createServer();
server.listen(config.port, () => {
  console.log(`Twiggy Genie listening on http://localhost:${config.port}`);
});

const shutdown = (signal: string): void => {
  console.log(`${signal} received, shutting down.`);
  server.close(() => process.exit(0));
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
