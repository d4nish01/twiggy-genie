/** Money rules, one place, integer rupees only (no floating point in totals). */

export const DELIVERY_BASE_FEE = 19;
export const DELIVERY_PER_KM = 4;
export const FREE_DELIVERY_ABOVE = 499;
export const TAX_RATE = 0.05; // 5% GST on the food subtotal

export interface PriceLine {
  unit_price: number;
  quantity: number;
}

export interface Totals {
  subtotal: number;
  delivery_fee: number;
  tax: number;
  total: number;
}

export function computeTotals(lines: PriceLine[], distanceKm: number): Totals {
  const subtotal = lines.reduce((sum, line) => sum + line.unit_price * line.quantity, 0);
  if (subtotal === 0) return { subtotal: 0, delivery_fee: 0, tax: 0, total: 0 };

  const distanceFee = Math.round(DELIVERY_PER_KM * Math.min(Math.max(distanceKm, 0), 12));
  const delivery_fee = subtotal >= FREE_DELIVERY_ABOVE ? 0 : DELIVERY_BASE_FEE + distanceFee;
  const tax = Math.round(subtotal * TAX_RATE);
  return { subtotal, delivery_fee, tax, total: subtotal + delivery_fee + tax };
}
