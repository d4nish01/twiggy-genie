/** Apply db/schema.sql. Idempotent: every statement is "if not exists". */
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { getDatabase, closeDatabase } from '../src/db/database.ts';

const schemaPath = fileURLToPath(new URL('../db/schema.sql', import.meta.url));

async function main(): Promise<void> {
  const db = getDatabase();
  const sql = await readFile(schemaPath, 'utf8');
  await db.exec(sql);
  console.log(`Schema applied to ${db.kind} database.`);
  await closeDatabase();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
