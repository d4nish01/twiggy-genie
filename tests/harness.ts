/**
 * A 60-line test harness instead of a framework.
 *
 * The suite runs sequentially against one in-process Postgres, so all it needs is a
 * name, a function, and an honest pass/fail count. Keeping it here means `npm test`
 * has no test-framework dependency to install or keep up to date.
 */
type TestFn = () => Promise<void> | void;

interface Entry {
  name: string;
  fn: TestFn;
}

const entries: Entry[] = [];
const beforeAllFns: TestFn[] = [];
const afterAllFns: TestFn[] = [];

export function test(name: string, fn: TestFn): void {
  entries.push({ name, fn });
}

export function beforeAll(fn: TestFn): void {
  beforeAllFns.push(fn);
}

export function afterAll(fn: TestFn): void {
  afterAllFns.push(fn);
}

export async function run(): Promise<number> {
  const started = Date.now();
  let passed = 0;
  const failed: string[] = [];

  for (const setup of beforeAllFns) {
    try {
      await setup();
    } catch (error) {
      console.error('setup failed:', error);
      return 1;
    }
  }

  for (const [index, entry] of entries.entries()) {
    const testStarted = Date.now();
    try {
      await entry.fn();
      passed += 1;
      console.log(`ok ${index + 1} - ${entry.name} (${Date.now() - testStarted} ms)`);
    } catch (error) {
      failed.push(entry.name);
      console.log(`not ok ${index + 1} - ${entry.name}`);
      console.error(error instanceof Error ? (error.stack ?? error.message) : error);
    }
  }

  for (const teardown of afterAllFns) {
    try {
      await teardown();
    } catch (error) {
      console.error('teardown failed:', error);
    }
  }

  console.log(`\n# tests ${entries.length}`);
  console.log(`# pass ${passed}`);
  console.log(`# fail ${failed.length}`);
  console.log(`# duration ${Date.now() - started} ms`);
  if (failed.length > 0) {
    console.log(`\nFailed: ${failed.join(', ')}`);
    return 1;
  }
  console.log('\nAll tests passed.');
  return 0;
}
