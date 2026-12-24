/** Test fixtures: a fresh in-memory Postgres (PGlite) with a small catalogue. */
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { PgliteDatabase } from '../src/db/database.ts';
import type { Database } from '../src/db/database.ts';
import { createUser } from '../src/db/users.ts';
import type { User } from '../src/domain/types.ts';

const schemaPath = fileURLToPath(new URL('../db/schema.sql', import.meta.url));

let shared: Database | null = null;

/**
 * One PGlite instance per test file, built on first use.
 *
 * Tests do not reset it: every test creates its own user and everything else
 * (carts, orders, confirmations, conversations) hangs off that user, so tests are
 * isolated by construction. A cascade delete between tests would do the same job
 * but leaks memory inside PGlite - 200 MB per call, which is enough to get the
 * test process OOM-killed on a small machine.
 */
export async function freshDatabase(): Promise<Database> {
  if (shared) return shared;
  const db = new PgliteDatabase(null);
  await db.exec(await readFile(schemaPath, 'utf8'));

  const restaurants = [
    ['R001', 'Tandoor Trail', 'Bengaluru', 'North Indian', 'Clay-oven plates and slow-cooked curries in Indiranagar.', 12.97, 77.64, 4.5, '11:00-23:00', true, 2],
    ['R002', 'Closed Canteen', 'Bengaluru', 'North Indian', 'Office canteen, shut for the long weekend.', 12.94, 77.62, 4.0, '09:00-18:00', false, 1],
    ['R003', 'Curry Leaf Kitchen', 'Bengaluru', 'South Indian', 'Home-style South Indian plates from a family kitchen.', 12.96, 77.58, 4.6, '08:00-22:00', true, 2],
  ];
  for (const row of restaurants) {
    await db.query(
      `insert into restaurants (id,name,city,cuisine,description,description_raw,lat,lng,rating,open_hours,is_open,price_band)
       values ($1,$2,$3,$4,$5,$5,$6,$7,$8,$9,$10,$11)`,
      row,
    );
  }

  const dishes = [
    ['D0001', 'R001', 'Charred Corn Ribs', 'veg', false, 3, ['dairy'], 180, 12, 4.4],
    ['D0002', 'R001', 'Chicken Tikka Roll', 'nonveg', false, 4, ['gluten'], 260, 22, 4.5],
    ['D0003', 'R001', 'Peanut Crunch Salad', 'veg', true, 2, ['peanut'], 140, 8, 4.2],
    ['D0004', 'R001', 'Jain Dal Khichdi', 'veg', true, 1, [], 620, 20, 4.3],
    ['D0005', 'R001', 'Roasted Eggplant Bowl', 'veg', true, 2, [], 210, 18, 4.1],
    ['D0006', 'R002', 'Cottage Cheese Skewers', 'veg', false, 3, ['dairy'], 260, 20, 4.0],
    ['D0007', 'R003', 'Groundnut Chutney Bowl', 'veg', true, 2, [], 90, 8, 4.2],
  ];
  for (const row of dishes) {
    await db.query(
      `insert into dishes (id,restaurant_id,name,veg_type,jain_friendly,spice_level,allergens,price,prep_minutes,rating)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      row,
    );
  }

  shared = db;
  return db;
}

export async function makeUser(db: Database, overrides: Partial<{ diet: string; allergens: string[]; budget: number }> = {}): Promise<User> {
  return createUser(db, {
    email: `test-${Math.random().toString(36).slice(2, 8)}@example.com`,
    passwordHash: 'scrypt$1$x$y',
    name: 'Test User',
    city: 'Bengaluru',
    address: '14, MG Road, Bengaluru 560001',
    lat: 12.9716,
    lng: 77.5946,
    diet: (overrides.diet ?? 'veg') as User['diet'],
    allergens: overrides.allergens ?? [],
    budget: overrides.budget ?? 500,
  });
}
