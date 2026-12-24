import { createHash, randomBytes } from 'node:crypto';
import type { Database } from './database.ts';
import type { OrderStatus, CartTotals } from '../domain/types.ts';
import type { Timeline } from '../domain/lifecycle.ts';

export interface OrderItemSnapshot {
  dish_id: string;
  name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
  veg_type: string;
  allergens: string[];
}

export interface OrderRow {
  id: string;
  user_id: string;
  restaurant_id: string;
  status: OrderStatus;
  subtotal: number;
  delivery_fee: number;
  tax: number;
  total: number;
  eta_minutes: number;
  address: string;
  items: OrderItemSnapshot[];
  timeline: Timeline;
  placed_at: string;
  cancelled_at: string | null;
}

const ORDER_COLUMNS =
  'id, user_id, restaurant_id, status, subtotal, delivery_fee, tax, total, eta_minutes, address, items, timeline, placed_at, cancelled_at';

/** A cart's identity for confirmation purposes: same restaurant, same dishes, same counts. */
export function cartFingerprint(restaurantId: string | null, items: { dish_id: string; quantity: number }[]): string {
  const body = items
    .map((item) => `${item.dish_id}:${item.quantity}`)
    .sort()
    .join(',');
  return createHash('sha256').update(`${restaurantId ?? 'none'}|${body}`).digest('hex');
}

export interface CreateOrderInput {
  userId: string;
  restaurantId: string;
  items: OrderItemSnapshot[];
  totals: CartTotals;
  etaMinutes: number;
  address: string;
  timeline: Timeline;
}

export async function createOrder(db: Database, input: CreateOrderInput): Promise<OrderRow> {
  const { rows } = await db.query<OrderRow>(
    `insert into orders (user_id, restaurant_id, status, subtotal, delivery_fee, tax, total, eta_minutes, address, items, timeline)
     values ($1,$2,'PLACED',$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb)
     returning ${ORDER_COLUMNS}`,
    [
      input.userId,
      input.restaurantId,
      input.totals.subtotal,
      input.totals.delivery_fee,
      input.totals.tax,
      input.totals.total,
      input.etaMinutes,
      input.address,
      JSON.stringify(input.items),
      JSON.stringify(input.timeline),
    ],
  );
  const order = rows[0];
  await db.query(`insert into order_events (order_id, status, at) values ($1,'PLACED',$2)`, [order.id, order.placed_at]);
  return order;
}

export async function listOrders(db: Database, userId: string, limit = 20): Promise<OrderRow[]> {
  const { rows } = await db.query<OrderRow>(
    `select ${ORDER_COLUMNS} from orders where user_id = $1 order by placed_at desc limit ${Math.min(limit, 50)}`,
    [userId],
  );
  return rows;
}

export async function getOrder(db: Database, userId: string, orderId: string): Promise<OrderRow | null> {
  const { rows } = await db.query<OrderRow>(
    `select ${ORDER_COLUMNS} from orders where id = $1 and user_id = $2`,
    [orderId, userId],
  );
  return rows[0] ?? null;
}

export async function markCancelled(db: Database, userId: string, orderId: string): Promise<OrderRow | null> {
  const { rows } = await db.query<OrderRow>(
    `update orders set status = 'CANCELLED', cancelled_at = now() where id = $1 and user_id = $2 returning ${ORDER_COLUMNS}`,
    [orderId, userId],
  );
  if (rows.length === 0) return null;
  await db.query(`insert into order_events (order_id, status, at) values ($1,'CANCELLED', now())`, [orderId]);
  return rows[0];
}

export async function recordEvent(db: Database, orderId: string, status: OrderStatus): Promise<void> {
  await db.query(`insert into order_events (order_id, status, at) values ($1,$2, now())`, [orderId, status]);
}

/* ------------------------------------------------------------------ */
/* Confirmation ids                                                    */
/* ------------------------------------------------------------------ */

export interface ConfirmationRow {
  id: string;
  user_id: string;
  cart_fingerprint: string;
  total: number;
  over_budget_ack: boolean;
  expires_at: string;
  consumed_at: string | null;
}

export function newConfirmationId(): string {
  return `cfm_${randomBytes(12).toString('base64url')}`;
}

export async function createConfirmation(
  db: Database,
  input: { id: string; userId: string; fingerprint: string; total: number; overBudgetAck: boolean; expiresAt: Date },
): Promise<ConfirmationRow> {
  const { rows } = await db.query<ConfirmationRow>(
    `insert into confirmations (id, user_id, cart_fingerprint, total, over_budget_ack, expires_at)
     values ($1,$2,$3,$4,$5,$6)
     returning id, user_id, cart_fingerprint, total, over_budget_ack, expires_at, consumed_at`,
    [input.id, input.userId, input.fingerprint, input.total, input.overBudgetAck, input.expiresAt],
  );
  return rows[0];
}

export async function findConfirmation(db: Database, id: string): Promise<ConfirmationRow | null> {
  const { rows } = await db.query<ConfirmationRow>(
    `select id, user_id, cart_fingerprint, total, over_budget_ack, expires_at, consumed_at
       from confirmations where id = $1`,
    [id],
  );
  return rows[0] ?? null;
}

/**
 * Consume a confirmation exactly once. The `consumed_at is null` predicate inside
 * the update makes this safe against two simultaneous place_order calls.
 */
export async function consumeConfirmation(db: Database, id: string, userId: string): Promise<boolean> {
  const { rows } = await db.query<{ id: string }>(
    `update confirmations set consumed_at = now()
      where id = $1 and user_id = $2 and consumed_at is null and expires_at > now()
      returning id`,
    [id, userId],
  );
  return rows.length > 0;
}

export async function releaseConfirmation(db: Database, id: string): Promise<void> {
  await db.query(`update confirmations set consumed_at = null where id = $1`, [id]);
}
