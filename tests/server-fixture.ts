/** One seeded database shared by the tests that boot the HTTP server. */
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

let ready: Promise<void> | null = null;

export function setupServerDatabase(): Promise<void> {
  ready ??= (async () => {
    process.env.DATABASE_URL = 'pglite';
    const { PgliteDatabase, setDatabase } = await import('../src/db/database.ts');
    const db = new PgliteDatabase(null);
    await db.exec(await readFile(fileURLToPath(new URL('../db/schema.sql', import.meta.url)), 'utf8'));
    await db.query(
      `insert into restaurants (id,name,city,cuisine,description,description_raw,lat,lng,rating,open_hours,is_open,price_band)
       values ('R001','Tandoor Trail','Bengaluru','North Indian','Clay-oven plates in Indiranagar.','Clay-oven plates in Indiranagar.',12.97,77.59,4.5,'11:00-23:00',true,2)`,
    );
    await db.query(
      `insert into dishes (id,restaurant_id,name,veg_type,jain_friendly,spice_level,allergens,price,prep_minutes,rating)
       values ('D0001','R001','Charred Corn Ribs','veg',true,3,'{dairy}',180,12,4.4)`,
    );
    setDatabase(db);
  })();
  return ready;
}
