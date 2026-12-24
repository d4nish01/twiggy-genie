/**
 * The order-status simulator.
 *
 * An order's whole timeline is computed once, at placement, and stored on the row.
 * The current status is then derived from the clock whenever anyone asks. That
 * keeps the app stateless (important on serverless hosts) and means tracking works
 * even if the process restarted between two calls.
 */
import type { OrderStatus } from './types.ts';

export type Timeline = Partial<Record<OrderStatus, string>>;

const SECOND = 1000;

export function buildTimeline(placedAt: Date, etaMinutes: number, scale: number): Timeline {
  const safeScale = scale > 0 ? scale : 1;
  const at = (seconds: number): string =>
    new Date(placedAt.getTime() + (seconds * SECOND) / safeScale).toISOString();

  return {
    PLACED: placedAt.toISOString(),
    ACCEPTED: at(30),
    PREPARING: at(90),
    OUT_FOR_DELIVERY: at(Math.max(150, Math.round(etaMinutes * 60 * 0.6))),
    DELIVERED: at(Math.max(240, Math.round(etaMinutes * 60))),
  };
}

/** The status an order has right now, given its stored timeline. */
export function statusAt(timeline: Timeline, storedStatus: OrderStatus, now: Date = new Date()): OrderStatus {
  if (storedStatus === 'CANCELLED') return 'CANCELLED';

  const ordered: OrderStatus[] = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];
  let current: OrderStatus = 'PLACED';
  for (const status of ordered) {
    const at = timeline[status];
    if (at && new Date(at).getTime() <= now.getTime()) current = status;
  }
  return current;
}

/** Cancelling is only possible before the food leaves the restaurant. */
export function canCancel(status: OrderStatus): boolean {
  return status === 'PLACED' || status === 'ACCEPTED' || status === 'PREPARING';
}

export function nextStatus(status: OrderStatus): OrderStatus | null {
  const ordered: OrderStatus[] = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];
  const index = ordered.indexOf(status);
  return index >= 0 && index < ordered.length - 1 ? ordered[index + 1] : null;
}
