/** Runs every test file in order. `npm test`. */
import './guardrails.test.ts';
import './commerce.test.ts';
import './http.test.ts';
import './vercel.test.ts';
import { run } from './harness.ts';

const code = await run();
process.exit(code);
