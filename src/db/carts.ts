import type { Database } from './database.ts';

export interface CartRow {
  id: string;
  user_id: string;
  restaurant_id: string | null;
  status: 'open' | 'ordered' | 'abandoned';
}

export interface CartItemRow {
  dish_id: string;
  quantity: number;
}

export async function getOpenCart(db: Database, userId: string): Promise<CartRow | null> {
  const { rows } = await db.query<CartRow>(
    `select id, user_id, restaurant_id, status from carts where user_id = $1 and status = 'open' limit 1`,
    [userId],
  );
  return rows[0] ?? null;
}

export async function getOrCreateCart(db: Database, userId: string, restaurantId: string | null): Promise<CartRow> {
  const existing = await getOpenCart(db, userId);
  if (existing) return existing;
  const { rows } = await db.query<CartRow>(
    `insert into carts (user_id, restaurant_id) values ($1,$2) returning id, user_id, restaurant_id, status`,
    [userId, restaurantId],
  );
  return rows[0];
}

export async function setCartRestaurant(db: Database, cartId: string, restaurantId: string): Promise<void> {
  await db.query(`update carts set restaurant_id = $2, updated_at = now() where id = $1`, [cartId, restaurantId]);
}

export async function listCartItems(db: Database, cartId: string): Promise<CartItemRow[]> {
  const { rows } = await db.query<CartItemRow>(
    `select dish_id, quantity from cart_items where cart_id = $1 order by dish_id`,
    [cartId],
  );
  return rows;
}

export async function upsertCartItem(db: Database, cartId: string, dishId: string, quantity: number): Promise<void> {
  await db.query(
    `insert into cart_items (cart_id, dish_id, quantity) values ($1,$2,$3)
     on conflict (cart_id, dish_id) do update set quantity = excluded.quantity`,
    [cartId, dishId, quantity],
  );
  await db.query(`update carts set updated_at = now() where id = $1`, [cartId]);
}

export async function removeCartItem(db: Database, cartId: string, dishId: string): Promise<void> {
  await db.query(`delete from cart_items where cart_id = $1 and dish_id = $2`, [cartId, dishId]);
  await db.query(`update carts set updated_at = now() where id = $1`, [cartId]);
}

export async function clearCart(db: Database, cartId: string): Promise<void> {
  await db.query(`delete from cart_items where cart_id = $1`, [cartId]);
  await db.query(`update carts set restaurant_id = null, updated_at = now() where id = $1`, [cartId]);
}

export async function closeCart(db: Database, cartId: string): Promise<void> {
  await db.query(`update carts set status = 'ordered', updated_at = now() where id = $1`, [cartId]);
}
