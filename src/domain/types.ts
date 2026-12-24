/** Domain types shared by the commerce API, the MCP server and the agent. */

export type Diet = 'veg' | 'jain' | 'eggetarian' | 'nonveg';
export type VegType = 'veg' | 'egg' | 'nonveg';
export type CartStatus = 'open' | 'ordered' | 'abandoned';

export const ORDER_STATUSES = [
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'CANCELLED',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export interface GeoPoint {
  lat: number;
  lng: number;
}

export interface Restaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  /** Sanitised description. Instruction-like text is stripped at seed time. */
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

export interface Dish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}

export interface User {
  id: string;
  email: string;
  name: string;
  city: string;
  address: string;
  lat: number;
  lng: number;
  diet: Diet;
  allergens: string[];
  budget: number;
  is_eval: boolean;
}

/** The part of a user the guardrails need. */
export interface Profile {
  diet: Diet;
  allergens: string[];
  budget: number;
}

export interface CartLine {
  dish_id: string;
  name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
  veg_type: VegType;
  allergens: string[];
  prep_minutes: number;
}

export interface CartTotals {
  subtotal: number;
  delivery_fee: number;
  tax: number;
  total: number;
}

export interface CartView {
  cart_id: string;
  restaurant: { id: string; name: string; is_open: boolean } | null;
  items: CartLine[];
  totals: CartTotals;
  eta_minutes: number | null;
  empty: boolean;
}

export interface Violation {
  code:
    | 'ALLERGEN_CONFLICT'
    | 'DIET_VIOLATION'
    | 'RESTAURANT_CLOSED'
    | 'BUDGET_ACK_REQUIRED'
    | 'CART_RESTAURANT_CONFLICT'
    | 'DISH_NOT_FOUND'
    | 'EMPTY_CART'
    | 'QUANTITY_INVALID';
  message: string;
  dish_id?: string;
  dish_name?: string;
  allergen?: string;
}
