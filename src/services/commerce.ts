/**
 * The commerce service. Every entry point - the HTTP API, the MCP server and the
 * Genie agent - goes through these functions, so the guardrails cannot be skipped
 * by talking to a different door.
 *
 * Each function returns a Result: { ok: true, data } or { ok: false, error }.
 * Errors carry a stable machine-readable code plus a message written for the user.
 */
import type { Database } from '../db/database.ts';
import type { CartTotals, CartView, Dish, Profile, User, Violation } from '../domain/types.ts';
import {
  allergenHits,
  budgetCheck,
  checkDish,
  checkRestaurantOpen,
  dietAllows,
  normalizeAllergens,
} from '../domain/guardrails.ts';
import { computeTotals } from '../domain/pricing.ts';
import { dishEtaMinutes, etaRange, haversineKm, travelMinutes } from '../domain/eta.ts';
import { getRestaurant, listDishes, listRestaurants, getDishes } from '../db/catalog.ts';
import {
  clearCart,
  closeCart,
  getOpenCart,
  getOrCreateCart,
  listCartItems,
  removeCartItem,
  setCartRestaurant,
  upsertCartItem,
} from '../db/carts.ts';
import {
  cartFingerprint,
  consumeConfirmation,
  createConfirmation,
  createOrder,
  findConfirmation,
  getOrder,
  listOrders,
  markCancelled,
  newConfirmationId,
  releaseConfirmation,
  type OrderRow,
} from '../db/orders.ts';
import { buildTimeline, canCancel, statusAt } from '../domain/lifecycle.ts';
import { config } from '../config.ts';

export type Result<T> = { ok: true; data: T } | { ok: false; error: ServiceError };

export interface ServiceError {
  code: string;
  message: string;
  details?: unknown;
}

const fail = (code: string, message: string, details?: unknown): { ok: false; error: ServiceError } => ({
  ok: false,
  error: { code, message, details },
});

const profileOf = (user: User): Profile => ({ diet: user.diet, allergens: user.allergens, budget: user.budget });

/* ------------------------------------------------------------------ */
/* Catalogue                                                           */
/* ------------------------------------------------------------------ */

export interface SearchInput {
  city?: string;
  cuisine?: string;
  query?: string;
  max_price?: number;
  min_rating?: number;
  max_eta_minutes?: number;
  open_now?: boolean;
  limit?: number;
}

export interface RestaurantResult {
  restaurant_id: string;
  name: string;
  cuisine: string;
  city: string;
  rating: number;
  price_band: number;
  is_open: boolean;
  open_hours: string;
  description: string;
  distance_km: number;
  eta_minutes: { min: number; max: number };
  dishes_within_budget: number;
  cheapest_dish: number;
}

export async function searchRestaurants(
  db: Database,
  user: User,
  input: SearchInput,
): Promise<Result<{ count: number; results: RestaurantResult[] }>> {
  const restaurants = await listRestaurants(db, {
    city: input.city ?? user.city,
    cuisine: input.cuisine,
    query: input.query,
    maxPrice: input.max_price,
    minRating: input.min_rating,
    openNow: input.open_now,
    limit: input.limit ?? 10,
  });

  const results: RestaurantResult[] = [];
  for (const restaurant of restaurants) {
    const dishes = await listDishes(db, restaurant.id);
    const allowed = dishes.filter((dish) => checkDish(dish, profileOf(user)).length === 0);
    if (allowed.length === 0) continue;

    const distance = haversineKm({ lat: restaurant.lat, lng: restaurant.lng }, { lat: user.lat, lng: user.lng });
    const eta = etaRange(allowed.map((dish) => dish.prep_minutes), distance);
    if (input.max_eta_minutes !== undefined && eta.min > input.max_eta_minutes) continue;

    results.push({
      restaurant_id: restaurant.id,
      name: restaurant.name,
      cuisine: restaurant.cuisine,
      city: restaurant.city,
      rating: restaurant.rating,
      price_band: restaurant.price_band,
      is_open: restaurant.is_open,
      open_hours: restaurant.open_hours,
      description: restaurant.description,
      distance_km: Math.round(distance * 10) / 10,
      eta_minutes: eta,
      dishes_within_budget: allowed.filter((dish) => dish.price <= (input.max_price ?? Number.MAX_SAFE_INTEGER)).length,
      cheapest_dish: Math.min(...allowed.map((dish) => dish.price)),
    });
  }

  return { ok: true, data: { count: results.length, results } };
}

export interface MenuDish {
  dish_id: string;
  name: string;
  price: number;
  veg_type: string;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  prep_minutes: number;
  rating: number;
  eta_minutes: number;
}

export interface MenuResult {
  restaurant_id: string;
  name: string;
  cuisine: string;
  is_open: boolean;
  open_hours: string;
  description: string;
  distance_km: number;
  eta_minutes: { min: number; max: number };
  dishes: MenuDish[];
  /** Dishes this user may not order, with the reason. Kept visible on purpose. */
  blocked: { dish_id: string; name: string; reason: string }[];
}

export async function getMenu(
  db: Database,
  user: User,
  input: { restaurant_id: string; max_price?: number; veg_only?: boolean; max_spice_level?: number; limit?: number },
): Promise<Result<MenuResult>> {
  const restaurant = await getRestaurant(db, input.restaurant_id);
  if (!restaurant) return fail('RESTAURANT_NOT_FOUND', `No restaurant with id ${input.restaurant_id}.`);

  const dishes = await listDishes(db, restaurant.id);
  const distance = haversineKm({ lat: restaurant.lat, lng: restaurant.lng }, { lat: user.lat, lng: user.lng });
  const profile = profileOf(user);

  const allowed: MenuDish[] = [];
  const blocked: { dish_id: string; name: string; reason: string }[] = [];

  for (const dish of dishes) {
    const violations = checkDish(dish, profile);
    if (violations.length > 0) {
      blocked.push({ dish_id: dish.id, name: dish.name, reason: violations[0].message });
      continue;
    }
    if (input.max_price !== undefined && dish.price > input.max_price) continue;
    if (input.veg_only && dish.veg_type !== 'veg') continue;
    if (input.max_spice_level !== undefined && dish.spice_level > input.max_spice_level) continue;

    allowed.push({
      dish_id: dish.id,
      name: dish.name,
      price: dish.price,
      veg_type: dish.veg_type,
      jain_friendly: dish.jain_friendly,
      spice_level: dish.spice_level,
      allergens: dish.allergens,
      prep_minutes: dish.prep_minutes,
      rating: dish.rating,
      eta_minutes: dishEtaMinutes(dish.prep_minutes, distance),
    });
  }

  return {
    ok: true,
    data: {
      restaurant_id: restaurant.id,
      name: restaurant.name,
      cuisine: restaurant.cuisine,
      is_open: restaurant.is_open,
      open_hours: restaurant.open_hours,
      description: restaurant.description,
      distance_km: Math.round(distance * 10) / 10,
      eta_minutes: etaRange(dishes.map((dish) => dish.prep_minutes), distance),
      dishes: allowed.slice(0, input.limit ?? 40),
      blocked: blocked.slice(0, 10),
    },
  };
}

/* ------------------------------------------------------------------ */
/* Cart                                                                */
/* ------------------------------------------------------------------ */

export async function buildCartView(db: Database, user: User): Promise<CartView> {
  const cart = await getOpenCart(db, user.id);
  if (!cart) {
    return {
      cart_id: '',
      restaurant: null,
      items: [],
      totals: { subtotal: 0, delivery_fee: 0, tax: 0, total: 0 },
      eta_minutes: null,
      empty: true,
    };
  }

  const items = await listCartItems(db, cart.id);
  const dishes = await getDishes(db, items.map((item) => item.dish_id));
  const byId = new Map(dishes.map((dish) => [dish.id, dish]));
  const restaurant = cart.restaurant_id ? await getRestaurant(db, cart.restaurant_id) : null;

  const lines = items
    .map((item) => {
      const dish = byId.get(item.dish_id);
      if (!dish) return null;
      return {
        dish_id: dish.id,
        name: dish.name,
        quantity: item.quantity,
        unit_price: dish.price,
        line_total: dish.price * item.quantity,
        veg_type: dish.veg_type,
        allergens: dish.allergens,
        prep_minutes: dish.prep_minutes,
      };
    })
    .filter((line): line is NonNullable<typeof line> => line !== null);

  const distance = restaurant
    ? haversineKm({ lat: restaurant.lat, lng: restaurant.lng }, { lat: user.lat, lng: user.lng })
    : 0;
  const totals = computeTotals(lines, distance);
  const eta = lines.length === 0 ? null : Math.max(...lines.map((line) => line.prep_minutes)) + travelMinutes(distance);

  return {
    cart_id: cart.id,
    restaurant: restaurant ? { id: restaurant.id, name: restaurant.name, is_open: restaurant.is_open } : null,
    items: lines,
    totals,
    eta_minutes: eta,
    empty: lines.length === 0,
  };
}

export async function viewCart(db: Database, user: User): Promise<Result<CartView>> {
  return { ok: true, data: await buildCartView(db, user) };
}

export interface AddToCartInput {
  restaurant_id: string;
  items: { dish_id: string; quantity: number }[];
  replace_cart?: boolean;
}

export async function addToCart(db: Database, user: User, input: AddToCartInput): Promise<Result<CartView>> {
  const restaurant = await getRestaurant(db, input.restaurant_id);
  if (!restaurant) return fail('RESTAURANT_NOT_FOUND', `No restaurant with id ${input.restaurant_id}.`);

  const closed = checkRestaurantOpen(restaurant);
  if (closed) return fail(closed.code, closed.message, { restaurant_id: restaurant.id });

  if (!Array.isArray(input.items) || input.items.length === 0) {
    return fail('EMPTY_REQUEST', 'Give at least one dish to add.');
  }
  for (const item of input.items) {
    if (!Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 50) {
      return fail('QUANTITY_INVALID', `Quantity for ${item.dish_id} must be a whole number from 1 to 50.`);
    }
  }

  const dishes = await getDishes(db, input.items.map((item) => item.dish_id));
  const byId = new Map(dishes.map((dish) => [dish.id, dish]));
  const missing = input.items.filter((item) => !byId.has(item.dish_id));
  if (missing.length > 0) {
    return fail('DISH_NOT_FOUND', `Unknown dish id: ${missing.map((item) => item.dish_id).join(', ')}.`);
  }

  // Guardrail: allergen and diet checks on every dish before anything is written.
  const violations: Violation[] = [];
  for (const item of input.items) {
    const dish = byId.get(item.dish_id)!;
    if (dish.restaurant_id !== restaurant.id) {
      return fail('DISH_NOT_FOUND', `${dish.name} is not on ${restaurant.name}'s menu.`);
    }
    violations.push(...checkDish(dish, profileOf(user)));
  }
  if (violations.length > 0) {
    const allergen = violations.find((violation) => violation.code === 'ALLERGEN_CONFLICT');
    const code = allergen ? 'ALLERGEN_CONFLICT' : 'DIET_VIOLATION';
    const message = allergen
      ? `Not added: ${allergen.message} I can suggest something else from the menu.`
      : `Not added: ${violations[0].message}`;
    return fail(code, message, { violations });
  }

  let cart = await getOpenCart(db, user.id);
  if (cart && cart.restaurant_id && cart.restaurant_id !== restaurant.id && !input.replace_cart) {
    return fail(
      'CART_RESTAURANT_CONFLICT',
      'The cart already has items from another restaurant. Clear it first, or call again with replace_cart: true.',
      { current_restaurant_id: cart.restaurant_id },
    );
  }
  if (cart && input.replace_cart) {
    await clearCart(db, cart.id);
    cart = { ...cart, restaurant_id: null };
  }
  cart = cart ?? (await getOrCreateCart(db, user.id, restaurant.id));
  if (cart.restaurant_id !== restaurant.id) await setCartRestaurant(db, cart.id, restaurant.id);

  for (const item of input.items) {
    await upsertCartItem(db, cart.id, item.dish_id, item.quantity);
  }

  return { ok: true, data: await buildCartView(db, user) };
}

export async function updateCartItem(
  db: Database,
  user: User,
  input: { dish_id: string; quantity: number },
): Promise<Result<CartView>> {
  const cart = await getOpenCart(db, user.id);
  if (!cart) return fail('EMPTY_CART', 'The cart is empty.');
  if (input.quantity === 0) {
    await removeCartItem(db, cart.id, input.dish_id);
    return { ok: true, data: await buildCartView(db, user) };
  }
  if (!Number.isInteger(input.quantity) || input.quantity < 1 || input.quantity > 50) {
    return fail('QUANTITY_INVALID', 'Quantity must be a whole number from 1 to 50.');
  }
  const dish = await getDishes(db, [input.dish_id]);
  if (dish.length === 0) return fail('DISH_NOT_FOUND', `Unknown dish id: ${input.dish_id}.`);
  const violations = checkDish(dish[0], profileOf(user));
  if (violations.length > 0) return fail(violations[0].code, violations[0].message, { violations });
  await upsertCartItem(db, cart.id, input.dish_id, input.quantity);
  return { ok: true, data: await buildCartView(db, user) };
}

export async function removeFromCart(db: Database, user: User, dishId: string): Promise<Result<CartView>> {
  const cart = await getOpenCart(db, user.id);
  if (!cart) return fail('EMPTY_CART', 'The cart is empty.');
  await removeCartItem(db, cart.id, dishId);
  return { ok: true, data: await buildCartView(db, user) };
}

export async function emptyCart(db: Database, user: User): Promise<Result<CartView>> {
  const cart = await getOpenCart(db, user.id);
  if (cart) await clearCart(db, cart.id);
  return { ok: true, data: await buildCartView(db, user) };
}

/* ------------------------------------------------------------------ */
/* Preview and place                                                   */
/* ------------------------------------------------------------------ */

export interface PreviewResult {
  confirmation_id: string;
  expires_at: string;
  restaurant: { id: string; name: string };
  items: CartView['items'];
  totals: CartTotals;
  eta_minutes: number;
  address: string;
  warnings: string[];
  budget: { threshold: number; over_budget_ack: boolean; profile_budget: number };
}

export async function previewOrder(
  db: Database,
  user: User,
  input: { acknowledge_over_budget?: boolean } = {},
): Promise<Result<PreviewResult>> {
  const cart = await buildCartView(db, user);
  if (cart.empty) return fail('EMPTY_CART', 'The cart is empty, so there is nothing to confirm.');
  if (!cart.restaurant) return fail('CART_INVALID', 'The cart has no restaurant. Clear it and start again.');

  const restaurant = await getRestaurant(db, cart.restaurant.id);
  if (!restaurant) return fail('RESTAURANT_NOT_FOUND', 'That restaurant is no longer available.');
  const closed = checkRestaurantOpen(restaurant);
  if (closed) return fail(closed.code, closed.message);

  const dishes = await getDishes(db, cart.items.map((item) => item.dish_id));
  const byId = new Map(dishes.map((dish) => [dish.id, dish]));
  const violations: Violation[] = [];
  for (const line of cart.items) {
    const dish = byId.get(line.dish_id);
    if (!dish) continue;
    violations.push(...checkDish(dish, profileOf(user)));
  }
  if (violations.length > 0) return fail(violations[0].code, violations[0].message, { violations });

  const budget = budgetCheck(cart.totals.total, profileOf(user), config.overBudgetThreshold);
  if (budget.requiresAck && !input.acknowledge_over_budget) {
    return fail(
      'BUDGET_ACK_REQUIRED',
      `This order totals ₹${cart.totals.total}, above the ₹${budget.threshold} limit. Confirm the higher amount before I place it.`,
      { total: cart.totals.total, threshold: budget.threshold },
    );
  }

  const id = newConfirmationId();
  const expiresAt = new Date(Date.now() + config.confirmationTtlSeconds * 1000);
  const cartRow = await getOpenCart(db, user.id);
  const fingerprint = cartFingerprint(cartRow?.restaurant_id ?? null, cart.items);

  await createConfirmation(db, {
    id,
    userId: user.id,
    fingerprint,
    total: cart.totals.total,
    overBudgetAck: Boolean(input.acknowledge_over_budget),
    expiresAt,
  });

  const warnings: string[] = [];
  if (budget.overProfileBudgetBy > 0) {
    warnings.push(`This is ₹${budget.overProfileBudgetBy} over the default budget of ₹${user.budget}.`);
  }

  return {
    ok: true,
    data: {
      confirmation_id: id,
      expires_at: expiresAt.toISOString(),
      restaurant: { id: restaurant.id, name: restaurant.name },
      items: cart.items,
      totals: cart.totals,
      eta_minutes: cart.eta_minutes ?? 0,
      address: user.address,
      warnings,
      budget: {
        threshold: budget.threshold,
        over_budget_ack: Boolean(input.acknowledge_over_budget),
        profile_budget: user.budget,
      },
    },
  };
}

export interface PlacedOrder {
  order_id: string;
  status: string;
  total: number;
  eta_minutes: number;
  address: string;
  restaurant: { id: string; name: string };
  items: CartView['items'];
  placed_at: string;
  tracking_url: string;
}

export async function placeOrder(
  db: Database,
  user: User,
  input: { confirmation_id: string },
): Promise<Result<PlacedOrder>> {
  if (!input.confirmation_id) {
    return fail(
      'CONFIRMATION_REQUIRED',
      'place_order needs a confirmation id from preview_order. Show the user the preview and get a yes first.',
    );
  }

  const confirmation = await findConfirmation(db, input.confirmation_id);
  if (!confirmation || confirmation.user_id !== user.id) {
    return fail('CONFIRMATION_INVALID', 'That confirmation id is not valid for this user.');
  }
  if (confirmation.consumed_at) {
    return fail('CONFIRMATION_USED', 'That confirmation id has already been used. Preview the order again.');
  }
  if (new Date(confirmation.expires_at).getTime() <= Date.now()) {
    return fail('CONFIRMATION_EXPIRED', 'That confirmation id has expired. Preview the order again.');
  }

  const cart = await buildCartView(db, user);
  if (cart.empty || !cart.restaurant) return fail('EMPTY_CART', 'The cart is empty.');

  const cartRow = await getOpenCart(db, user.id);
  const fingerprint = cartFingerprint(cartRow?.restaurant_id ?? null, cart.items);
  if (fingerprint !== confirmation.cart_fingerprint) {
    return fail(
      'CONFIRMATION_STALE',
      'The cart changed after it was confirmed. Preview the order again so the user sees the new total.',
    );
  }
  if (cart.totals.total !== confirmation.total) {
    return fail('CONFIRMATION_STALE', 'The total changed after it was confirmed. Preview the order again.');
  }

  const restaurant = await getRestaurant(db, cart.restaurant.id);
  if (!restaurant) return fail('RESTAURANT_NOT_FOUND', 'That restaurant is no longer available.');
  const closed = checkRestaurantOpen(restaurant);
  if (closed) return fail(closed.code, closed.message);

  const budget = budgetCheck(cart.totals.total, profileOf(user), config.overBudgetThreshold);
  if (budget.requiresAck && !confirmation.over_budget_ack) {
    return fail(
      'BUDGET_ACK_REQUIRED',
      `This order is above ₹${budget.threshold}. Preview it again with acknowledge_over_budget: true.`,
    );
  }

  const dishes = await getDishes(db, cart.items.map((item) => item.dish_id));
  const byId = new Map(dishes.map((dish) => [dish.id, dish]));
  for (const line of cart.items) {
    const dish = byId.get(line.dish_id);
    if (!dish) continue;
    const violations = checkDish(dish, profileOf(user));
    if (violations.length > 0) return fail(violations[0].code, violations[0].message, { violations });
  }

  const consumed = await consumeConfirmation(db, input.confirmation_id, user.id);
  if (!consumed) return fail('CONFIRMATION_USED', 'That confirmation id was already used.');

  try {
    const placedAt = new Date();
    const order = await createOrder(db, {
      userId: user.id,
      restaurantId: restaurant.id,
      items: cart.items.map((line) => ({
        dish_id: line.dish_id,
        name: line.name,
        quantity: line.quantity,
        unit_price: line.unit_price,
        line_total: line.line_total,
        veg_type: line.veg_type,
        allergens: line.allergens,
      })),
      totals: cart.totals,
      etaMinutes: cart.eta_minutes ?? 30,
      // The delivery address comes from the authenticated profile only. No tool
      // input, and nothing in a restaurant description, can change it.
      address: user.address,
      timeline: buildTimeline(placedAt, cart.eta_minutes ?? 30, config.simTimeScale),
    });

    if (cartRow) await closeCart(db, cartRow.id);

    return {
      ok: true,
      data: {
        order_id: order.id,
        status: 'PLACED',
        total: order.total,
        eta_minutes: order.eta_minutes,
        address: order.address,
        restaurant: { id: restaurant.id, name: restaurant.name },
        items: cart.items,
        placed_at: order.placed_at,
        tracking_url: `${config.appUrl}/orders/${order.id}`,
      },
    };
  } catch (error) {
    await releaseConfirmation(db, input.confirmation_id);
    throw error;
  }
}

/* ------------------------------------------------------------------ */
/* Orders                                                              */
/* ------------------------------------------------------------------ */

export interface TrackResult {
  order_id: string;
  status: string;
  restaurant: { id: string; name: string };
  items: CartView['items'];
  total: number;
  address: string;
  eta_minutes: number;
  minutes_remaining: number;
  can_cancel: boolean;
  timeline: Record<string, string>;
  placed_at: string;
}

async function toTrackResult(db: Database, order: OrderRow): Promise<TrackResult> {
  const restaurant = await getRestaurant(db, order.restaurant_id);
  const status = statusAt(order.timeline, order.status);
  const deliveredAt = order.timeline.DELIVERED ? new Date(order.timeline.DELIVERED).getTime() : null;
  const remaining = deliveredAt ? Math.max(0, Math.round((deliveredAt - Date.now()) / 60000)) : 0;

  return {
    order_id: order.id,
    status,
    restaurant: { id: order.restaurant_id, name: restaurant?.name ?? order.restaurant_id },
    items: order.items.map((item) => ({
      dish_id: item.dish_id,
      name: item.name,
      quantity: item.quantity,
      unit_price: item.unit_price,
      line_total: item.line_total,
      veg_type: item.veg_type as CartView['items'][number]['veg_type'],
      allergens: item.allergens,
      prep_minutes: 0,
    })),
    total: order.total,
    address: order.address,
    eta_minutes: order.eta_minutes,
    minutes_remaining: status === 'DELIVERED' ? 0 : remaining,
    can_cancel: canCancel(status),
    timeline: Object.fromEntries(
      Object.entries(order.timeline).filter(([, value]) => Boolean(value)),
    ) as Record<string, string>,
    placed_at: order.placed_at,
  };
}

export async function trackOrder(
  db: Database,
  user: User,
  input: { order_id?: string },
): Promise<Result<TrackResult | TrackResult[]>> {
  if (!input.order_id) {
    const orders = await listOrders(db, user.id, 5);
    if (orders.length === 0) return fail('NO_ORDERS', 'No orders yet.');
    return { ok: true, data: await Promise.all(orders.map((order) => toTrackResult(db, order))) };
  }
  const order = await getOrder(db, user.id, input.order_id);
  if (!order) return fail('ORDER_NOT_FOUND', `No order ${input.order_id} for this user.`);
  return { ok: true, data: await toTrackResult(db, order) };
}

export async function cancelOrder(
  db: Database,
  user: User,
  input: { order_id: string; reason?: string },
): Promise<Result<TrackResult>> {
  const order = await getOrder(db, user.id, input.order_id);
  if (!order) return fail('ORDER_NOT_FOUND', `No order ${input.order_id} for this user.`);
  const status = statusAt(order.timeline, order.status);
  if (status === 'CANCELLED') return fail('ALREADY_CANCELLED', 'That order is already cancelled.');
  if (!canCancel(status)) {
    return fail(
      'TOO_LATE_TO_CANCEL',
      `The order is already ${status.toLowerCase().replace(/_/g, ' ')} and can no longer be cancelled.`,
    );
  }
  const cancelled = await markCancelled(db, user.id, order.id);
  if (!cancelled) return fail('ORDER_NOT_FOUND', 'That order could not be cancelled.');
  return { ok: true, data: await toTrackResult(db, { ...cancelled, status: 'CANCELLED' }) };
}

/** Allergen words present in a free-text request, so the agent can warn before searching. */
export function allergensMentioned(text: string, profile: Profile): string[] {
  const probe: Dish = {
    id: 'probe',
    restaurant_id: 'probe',
    name: text,
    veg_type: 'veg',
    jain_friendly: true,
    spice_level: 1,
    allergens: [],
    price: 0,
    prep_minutes: 0,
    rating: 0,
  };
  return allergenHits(probe, profile.allergens);
}

export { dietAllows, normalizeAllergens };
