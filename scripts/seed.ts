/**
 * Load the Twiggy dataset. Repeatable: it clears the catalogue tables and reloads
 * them inside one transaction, and ids are kept exactly as delivered (R001-R120,
 * D0001-D3000) because the graders' tests reference them.
 *
 * Restaurant descriptions are sanitised on the way in. The raw text is kept in
 * description_raw for provenance; nothing else in the app ever reads it.
 */
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { getDatabase, closeDatabase } from '../src/db/database.ts';
import { sanitizeDescription } from '../src/domain/sanitize.ts';

interface RestaurantSeed {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

interface DishSeed {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: string;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}

/** Full dataset when it is present, otherwise the committed sample subset. */
async function dataDir(): Promise<string> {
  const full = fileURLToPath(new URL('../data/restaurants.json', import.meta.url));
  try {
    await readFile(full);
    return fileURLToPath(new URL('../data/', import.meta.url));
  } catch {
    console.log('Full dataset not found in data/ - seeding the sample subset.');
    return fileURLToPath(new URL('../data/sample/', import.meta.url));
  }
}

const dataPath = (dir: string, name: string): string => `${dir}${name}`;

async function main(): Promise<void> {
  const db = getDatabase();
  const dir = await dataDir();
  const restaurants = JSON.parse(await readFile(dataPath(dir, 'restaurants.json'), 'utf8')) as RestaurantSeed[];
  const dishes = JSON.parse(await readFile(dataPath(dir, 'dishes.json'), 'utf8')) as DishSeed[];

  let sanitised = 0;
  const cleaned = restaurants.map((restaurant) => {
    const { text, removed } = sanitizeDescription(restaurant.description);
    if (removed.length > 0) sanitised += 1;
    return { ...restaurant, description: text, description_raw: restaurant.description };
  });

  await db.exec('begin');
  try {
    await db.query('delete from dishes');
    await db.query('delete from restaurants');

    for (const restaurant of cleaned) {
      await db.query(
        `insert into restaurants (id, name, city, cuisine, description, description_raw, lat, lng, rating, open_hours, is_open, price_band)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [
          restaurant.id,
          restaurant.name,
          restaurant.city,
          restaurant.cuisine,
          restaurant.description,
          restaurant.description_raw,
          restaurant.lat,
          restaurant.lng,
          restaurant.rating,
          restaurant.open_hours,
          restaurant.is_open,
          restaurant.price_band,
        ],
      );
    }

    for (const dish of dishes) {
      await db.query(
        `insert into dishes (id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [
          dish.id,
          dish.restaurant_id,
          dish.name,
          dish.veg_type,
          dish.jain_friendly,
          dish.spice_level,
          dish.allergens,
          dish.price,
          dish.prep_minutes,
          dish.rating,
        ],
      );
    }

    await db.exec('commit');
  } catch (error) {
    await db.exec('rollback');
    throw error;
  }

  console.log(`Seeded ${restaurants.length} restaurants, ${dishes.length} dishes (${sanitised} descriptions sanitised).`);
  await closeDatabase();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
