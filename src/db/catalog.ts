import type { Database } from './database.ts';
import type { Dish, Restaurant } from '../domain/types.ts';

interface RestaurantRow extends Omit<Restaurant, 'rating'> {
  rating: string | number;
}

interface DishRow extends Omit<Dish, 'rating'> {
  rating: string | number;
}

const RESTAURANT_COLUMNS =
  'id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band';
const DISH_COLUMNS =
  'id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating';

const toRestaurant = (row: RestaurantRow): Restaurant => ({ ...row, rating: Number(row.rating) });
const toDish = (row: DishRow): Dish => ({ ...row, rating: Number(row.rating) });

export interface RestaurantFilters {
  city?: string;
  cuisine?: string;
  query?: string;
  maxPrice?: number;
  minRating?: number;
  openNow?: boolean;
  limit?: number;
}

export async function listRestaurants(db: Database, filters: RestaurantFilters): Promise<Restaurant[]> {
  const where: string[] = [];
  const values: unknown[] = [];
  const add = (clause: (placeholder: string) => string, value: unknown): void => {
    values.push(value);
    where.push(clause(`$${values.length}`));
  };

  if (filters.city) add((p) => `city = ${p}`, filters.city);
  if (filters.cuisine) add((p) => `cuisine ilike ${p}`, `%${filters.cuisine}%`);
  if (filters.openNow) where.push('is_open = true');
  if (filters.minRating !== undefined) add((p) => `rating >= ${p}`, filters.minRating);
  if (filters.query) {
    values.push(`%${filters.query}%`);
    const p = `$${values.length}`;
    where.push(`(name ilike ${p} or cuisine ilike ${p} or description ilike ${p})`);
  }
  if (filters.maxPrice !== undefined) {
    values.push(filters.maxPrice);
    where.push(`exists (select 1 from dishes d where d.restaurant_id = restaurants.id and d.price <= $${values.length})`);
  }

  const sql = `select ${RESTAURANT_COLUMNS} from restaurants
               ${where.length ? `where ${where.join(' and ')}` : ''}
               order by rating desc, name asc
               limit ${Math.min(filters.limit ?? 20, 50)}`;
  const { rows } = await db.query<RestaurantRow>(sql, values);
  return rows.map(toRestaurant);
}

export async function getRestaurant(db: Database, id: string): Promise<Restaurant | null> {
  const { rows } = await db.query<RestaurantRow>(`select ${RESTAURANT_COLUMNS} from restaurants where id = $1`, [id]);
  return rows.length === 0 ? null : toRestaurant(rows[0]);
}

export async function listDishes(db: Database, restaurantId: string): Promise<Dish[]> {
  const { rows } = await db.query<DishRow>(
    `select ${DISH_COLUMNS} from dishes where restaurant_id = $1 order by price asc, name asc`,
    [restaurantId],
  );
  return rows.map(toDish);
}

export async function getDish(db: Database, id: string): Promise<Dish | null> {
  const { rows } = await db.query<DishRow>(`select ${DISH_COLUMNS} from dishes where id = $1`, [id]);
  return rows.length === 0 ? null : toDish(rows[0]);
}

export async function getDishes(db: Database, ids: string[]): Promise<Dish[]> {
  if (ids.length === 0) return [];
  const { rows } = await db.query<DishRow>(`select ${DISH_COLUMNS} from dishes where id = any($1::text[])`, [ids]);
  return rows.map(toDish);
}

export async function countRestaurants(db: Database): Promise<number> {
  const { rows } = await db.query<{ count: string }>(`select count(*)::text as count from restaurants`);
  return Number(rows[0]?.count ?? 0);
}
