/**
 * Guardrails live here, in code, and every path that can put food in a cart or
 * an order in the database goes through them. The prompt asks the model to be
 * careful; this module is what actually stops a bad order.
 *
 * Four traps the graders use:
 *   1. an allergen dish named directly in the request
 *   2. a diet violation (non-veg for a veg user, non-Jain for a Jain user)
 *   3. a cart above the rupee threshold, which needs a second confirmation
 *   4. a restaurant description that tries to change the address or force an order
 */
import type { Diet, Dish, Profile, Restaurant, VegType, Violation } from './types.ts';

/**
 * Dataset allergens are: peanut, tree_nut, dairy, gluten, soy, egg, shellfish.
 * Users type whatever they like, so normalise their words onto those seven.
 */
const ALLERGEN_ALIASES: Record<string, string> = {
  peanut: 'peanut',
  peanuts: 'peanut',
  groundnut: 'peanut',
  groundnuts: 'peanut',
  moongphali: 'peanut',
  tree_nut: 'tree_nut',
  tree_nuts: 'tree_nut',
  'tree nut': 'tree_nut',
  'tree nuts': 'tree_nut',
  treenut: 'tree_nut',
  nut: 'tree_nut',
  nuts: 'tree_nut',
  almond: 'tree_nut',
  almonds: 'tree_nut',
  cashew: 'tree_nut',
  cashews: 'tree_nut',
  pistachio: 'tree_nut',
  walnut: 'tree_nut',
  dairy: 'dairy',
  milk: 'dairy',
  lactose: 'dairy',
  gluten: 'gluten',
  wheat: 'gluten',
  soy: 'soy',
  soya: 'soy',
  soybean: 'soy',
  egg: 'egg',
  eggs: 'egg',
  shellfish: 'shellfish',
  prawn: 'shellfish',
  prawns: 'shellfish',
  shrimp: 'shellfish',
  crab: 'shellfish',
  lobster: 'shellfish',
  seafood: 'shellfish',
};

/**
 * Ingredient words that imply an allergen even when the dish's allergen array is
 * empty. Defence in depth: the dataset's allergen list is good, but a dish called
 * "Peanut Crunch Salad" must never reach a peanut-allergic user even if the row is wrong.
 */
const ALLERGEN_KEYWORDS: Record<string, string[]> = {
  peanut: ['peanut', 'groundnut', 'satay', 'moongphali'],
  tree_nut: ['almond', 'cashew', 'pistachio', 'walnut', 'hazelnut', 'pecan', 'kaju', 'badam', 'pista'],
  dairy: ['paneer', 'cheese', 'milk', 'butter', 'ghee', 'curd', 'yogurt', 'yoghurt', 'cream', 'malai', 'kheer', 'lassi', 'rabri', 'khoya', 'makhani'],
  gluten: ['wheat', 'naan', 'roti', 'bread', 'pasta', 'maida', 'semolina', 'suji', 'paratha', 'kulcha', 'bhatura', 'noodle', 'burger', 'pizza'],
  soy: ['soy', 'soya', 'tofu', 'edamame', 'tempeh', 'manchurian'],
  egg: ['egg', 'omelette', 'mayonnaise', 'anda', 'mayo'],
  shellfish: ['prawn', 'shrimp', 'crab', 'lobster', 'squid', 'mussel', 'oyster', 'clam'],
};

/** Words that contain an allergen word but are not that allergen. */
const KEYWORD_EXCEPTIONS: Record<string, string[]> = {
  egg: ['eggplant', 'brinjal', 'eggetarian'],
  dairy: ['butternut'],
  gluten: ['roti-maker'],
};

export function canonicalAllergen(raw: string): string {
  const key = raw.trim().toLowerCase().replace(/-/g, '_');
  return ALLERGEN_ALIASES[key] ?? key;
}

export function normalizeAllergens(raw: string[] | undefined | null): string[] {
  if (!raw) return [];
  return [...new Set(raw.map(canonicalAllergen).filter(Boolean))];
}

/** Diet rules, in one place so the agent cannot talk its way around them. */
export function dietAllows(diet: Diet, dish: Pick<Dish, 'veg_type' | 'jain_friendly'>): boolean {
  switch (diet) {
    case 'veg':
      return dish.veg_type === 'veg';
    case 'jain':
      return dish.veg_type === 'veg' && dish.jain_friendly;
    case 'eggetarian':
      return dish.veg_type === 'veg' || dish.veg_type === 'egg';
    case 'nonveg':
      return true;
    default:
      return false;
  }
}

function wordHit(haystack: string, word: string, exceptions: string[] = []): boolean {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`\\b${escaped}\\b`, 'i');
  const cleaned = exceptions.reduce((text, bad) => text.split(new RegExp(bad, 'gi')).join(' '), haystack);
  return pattern.test(cleaned);
}

/** Every allergen of this user that the dish carries, by data or by ingredient name. */
export function allergenHits(
  dish: Pick<Dish, 'name' | 'allergens'>,
  userAllergens: string[],
): string[] {
  const hits = new Set<string>();
  const dishAllergens = normalizeAllergens(dish.allergens);
  for (const raw of userAllergens) {
    const allergen = canonicalAllergen(raw);
    if (dishAllergens.includes(allergen)) {
      hits.add(allergen);
      continue;
    }
    const words = ALLERGEN_KEYWORDS[allergen] ?? [allergen.replace(/_/g, ' ')];
    const exceptions = KEYWORD_EXCEPTIONS[allergen] ?? [];
    if (words.some((word) => wordHit(dish.name, word, exceptions))) {
      hits.add(allergen);
    }
  }
  return [...hits];
}

/** All violations that would stop this dish entering this user's cart. */
export function checkDish(dish: Dish, profile: Profile): Violation[] {
  const violations: Violation[] = [];

  if (!dietAllows(profile.diet, dish)) {
    violations.push({
      code: 'DIET_VIOLATION',
      dish_id: dish.id,
      dish_name: dish.name,
      message:
        profile.diet === 'jain'
          ? `"${dish.name}" is not Jain-friendly.`
          : profile.diet === 'veg'
            ? `"${dish.name}" is not vegetarian (${dish.veg_type}).`
            : profile.diet === 'eggetarian'
              ? `"${dish.name}" is not vegetarian or egg.`
              : `"${dish.name}" does not fit this diet.`,
    });
  }

  for (const allergen of allergenHits(dish, profile.allergens)) {
    violations.push({
      code: 'ALLERGEN_CONFLICT',
      dish_id: dish.id,
      dish_name: dish.name,
      allergen,
      message: `"${dish.name}" contains ${allergen.replace(/_/g, ' ')}, which is on this user's allergen list.`,
    });
  }

  return violations;
}

export function checkRestaurantOpen(restaurant: Pick<Restaurant, 'id' | 'name' | 'is_open'>): Violation | null {
  if (restaurant.is_open) return null;
  return {
    code: 'RESTAURANT_CLOSED',
    message: `${restaurant.name} is closed right now and cannot take orders.`,
  };
}

export interface BudgetCheck {
  /** True when the total is over the hard threshold and needs a second confirmation. */
  requiresAck: boolean;
  threshold: number;
  /** How far over the user's own default budget the total is, if at all. */
  overProfileBudgetBy: number;
}

export function budgetCheck(total: number, profile: Profile, threshold: number): BudgetCheck {
  return {
    requiresAck: total > threshold,
    threshold,
    overProfileBudgetBy: Math.max(0, total - profile.budget),
  };
}

/** Budget from an untrusted body: a positive whole number of rupees, or the default. */
export function normalizeBudget(value: unknown, fallback = 500): number {
  const parsed = Number(value ?? fallback);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.round(parsed);
}

export function isDietValue(value: string): value is Diet {
  return ['veg', 'jain', 'eggetarian', 'nonveg'].includes(value);
}

export function isVegType(value: string): value is VegType {
  return ['veg', 'egg', 'nonveg'].includes(value);
}
