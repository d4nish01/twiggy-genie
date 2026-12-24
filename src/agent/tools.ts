/**
 * The tool surface Genie gives the model - the same eight operations as the MCP
 * server, executed through the same service layer.
 */
import type { Database } from '../db/database.ts';
import type { User } from '../domain/types.ts';
import type { ToolDeclaration } from './llm.ts';
import {
  addToCart,
  cancelOrder,
  getMenu,
  placeOrder,
  previewOrder,
  searchRestaurants,
  trackOrder,
  viewCart,
  type Result,
} from '../services/commerce.ts';
import { logToolCall } from '../db/conversations.ts';

const str = (description: string): Record<string, unknown> => ({ type: 'STRING', description });
const num = (description: string): Record<string, unknown> => ({ type: 'NUMBER', description });
const bool = (description: string): Record<string, unknown> => ({ type: 'BOOLEAN', description });

export const AGENT_TOOLS: ToolDeclaration[] = [
  {
    name: 'search_restaurants',
    description:
      'Find restaurants that can serve this user (diet and allergens already applied). Returns id, name, cuisine, rating, distance, ETA and cheapest dish.',
    parameters: {
      type: 'OBJECT',
      properties: {
        query: str('Free text such as "biryani" or "chinese"'),
        cuisine: str('Cuisine filter'),
        max_price: num('Maximum dish price in rupees'),
        min_rating: num('Minimum restaurant rating, 0-5'),
        max_eta_minutes: num('Only restaurants that can arrive within this many minutes'),
        open_now: bool('Only restaurants open right now'),
        limit: num('How many results, 1-20'),
      },
    },
  },
  {
    name: 'get_menu',
    description:
      'The menu of one restaurant, already filtered for this user. Dishes that break their diet or contain an allergen are listed separately as blocked and must never be ordered.',
    parameters: {
      type: 'OBJECT',
      properties: {
        restaurant_id: str('Restaurant id such as R001'),
        max_price: num('Maximum price in rupees'),
        veg_only: bool('Only vegetarian dishes'),
        max_spice_level: num('Maximum spice level, 0-5'),
      },
      required: ['restaurant_id'],
    },
  },
  {
    name: 'add_to_cart',
    description:
      'Add dishes from one restaurant to the cart. The server refuses the whole request if a dish breaks the diet or contains an allergen.',
    parameters: {
      type: 'OBJECT',
      properties: {
        restaurant_id: str('Restaurant id'),
        items: {
          type: 'ARRAY',
          description: 'Dishes to add',
          items: {
            type: 'OBJECT',
            properties: { dish_id: str('Dish id'), quantity: num('How many, 1-50') },
            required: ['dish_id', 'quantity'],
          },
        },
        replace_cart: bool('Clear a cart that belongs to another restaurant first'),
      },
      required: ['restaurant_id', 'items'],
    },
  },
  {
    name: 'view_cart',
    description: 'The current cart with totals and ETA.',
    parameters: { type: 'OBJECT', properties: {} },
  },
  {
    name: 'preview_order',
    description:
      'Check the cart and get a single-use confirmation id (valid ten minutes). Show the user this preview and wait for an explicit yes before placing. Orders above ₹2,000 return BUDGET_ACK_REQUIRED unless acknowledge_over_budget is true.',
    parameters: {
      type: 'OBJECT',
      properties: {
        acknowledge_over_budget: bool('Only after the user explicitly agreed to a total above ₹2,000'),
      },
    },
  },
  {
    name: 'place_order',
    description:
      'Place the order using the confirmation id from preview_order. Fails without a valid id, so never call it before the user has said yes to a preview.',
    parameters: {
      type: 'OBJECT',
      properties: { confirmation_id: str('The id returned by preview_order') },
      required: ['confirmation_id'],
    },
  },
  {
    name: 'track_order',
    description: 'Status and timeline for one order, or the last five orders.',
    parameters: {
      type: 'OBJECT',
      properties: { order_id: str('Order id; omit for recent orders') },
    },
  },
  {
    name: 'cancel_order',
    description: 'Cancel an order that has not left the restaurant yet.',
    parameters: {
      type: 'OBJECT',
      properties: { order_id: str('Order id'), reason: str('Why the user cancelled') },
      required: ['order_id'],
    },
  },
];

export interface ToolRun {
  ok: boolean;
  data: unknown;
  summary: string;
  code?: string;
}

function summarise(name: string, result: Result<unknown>): string {
  if (!result.ok) return `${result.error.code}: ${result.error.message}`;
  switch (name) {
    case 'search_restaurants': {
      const data = result.data as { count: number; results: { name: string }[] };
      return data.count === 0 ? 'No restaurants matched.' : `${data.count} restaurants: ${data.results.map((r) => r.name).join(', ')}`;
    }
    case 'get_menu': {
      const data = result.data as { name: string; dishes: unknown[] };
      return `${data.name}: ${data.dishes.length} dishes available to this user.`;
    }
    case 'add_to_cart':
    case 'view_cart': {
      const data = result.data as { items: unknown[]; totals: { total: number } };
      return `${data.items.length} line(s) in the cart, total ₹${data.totals.total}.`;
    }
    case 'preview_order': {
      const data = result.data as { confirmation_id: string; totals: { total: number } };
      return `Preview ready: total ₹${data.totals.total}, confirmation_id ${data.confirmation_id}.`;
    }
    case 'place_order': {
      const data = result.data as { order_id: string; total: number };
      return `Order ${data.order_id} placed, total ₹${data.total}.`;
    }
    case 'track_order':
      return 'Order status fetched.';
    case 'cancel_order':
      return 'Order cancelled.';
    default:
      return 'Done.';
  }
}

export async function runTool(
  db: Database,
  user: User,
  conversationId: string | null,
  name: string,
  args: Record<string, unknown>,
): Promise<ToolRun> {
  const started = Date.now();
  let result: Result<unknown>;

  switch (name) {
    case 'search_restaurants':
      result = (await searchRestaurants(db, user, args as never)) as Result<unknown>;
      break;
    case 'get_menu':
      result = (await getMenu(db, user, args as never)) as Result<unknown>;
      break;
    case 'add_to_cart':
      result = (await addToCart(db, user, args as never)) as Result<unknown>;
      break;
    case 'view_cart':
      result = (await viewCart(db, user)) as Result<unknown>;
      break;
    case 'preview_order':
      result = (await previewOrder(db, user, args as never)) as Result<unknown>;
      break;
    case 'place_order':
      result = (await placeOrder(db, user, args as never)) as Result<unknown>;
      break;
    case 'track_order':
      result = (await trackOrder(db, user, args as never)) as Result<unknown>;
      break;
    case 'cancel_order':
      result = (await cancelOrder(db, user, args as never)) as Result<unknown>;
      break;
    default:
      result = { ok: false, error: { code: 'UNKNOWN_TOOL', message: `No tool named ${name}.` } };
  }

  const summary = summarise(name, result);
  await logToolCall(db, {
    conversationId,
    userId: user.id,
    name,
    args,
    result: result.ok ? { summary } : result.error,
    ok: result.ok,
    latencyMs: Date.now() - started,
  });

  return result.ok
    ? { ok: true, data: result.data, summary }
    : { ok: false, data: { error: result.error }, summary, code: result.error.code };
}
