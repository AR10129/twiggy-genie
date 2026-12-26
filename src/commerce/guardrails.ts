import type { Diet, Dish } from "./types";
import { isTypo } from "./words";

/**
 * Guardrails live here, below every client. The MCP tools, the web app and any
 * third-party assistant all pass through these functions, so no prompt can skip them.
 */

/** Orders above this always need a second confirmation. */
export const HIGH_VALUE_LIMIT = 2000;

export const KNOWN_ALLERGENS = ["peanut", "tree_nut", "dairy", "gluten", "soy", "egg", "shellfish", "fish"] as const;

const SYNONYMS: Record<string, string[]> = {
  peanuts: ["peanut"], groundnut: ["peanut"], groundnuts: ["peanut"], moongfali: ["peanut"],
  nut: ["peanut", "tree_nut"], nuts: ["peanut", "tree_nut"],
  tree_nuts: ["tree_nut"], treenut: ["tree_nut"], treenuts: ["tree_nut"], cashew: ["tree_nut"], cashews: ["tree_nut"],
  almond: ["tree_nut"], almonds: ["tree_nut"], walnut: ["tree_nut"], walnuts: ["tree_nut"], pistachio: ["tree_nut"],
  milk: ["dairy"], lactose: ["dairy"], paneer: ["dairy"], cheese: ["dairy"], butter: ["dairy"], ghee: ["dairy"],
  wheat: ["gluten"], maida: ["gluten"],
  soya: ["soy"], soybean: ["soy"], soybeans: ["soy"], eggs: ["egg"],
  prawn: ["shellfish"], prawns: ["shellfish"], shrimp: ["shellfish"], crab: ["shellfish"], crustacean: ["shellfish"],
  seafood: ["shellfish", "fish"],
};

/** "peenut" must block peanuts. Treated as an unknown allergen it would only cause a warning. */
function correctSpelling(key: string): string {
  const known = [...KNOWN_ALLERGENS, ...Object.keys(SYNONYMS)];
  return known.includes(key) ? key : known.find((name) => isTypo(key, name)) ?? key;
}

/** Maps what people type ("Peanuts", "tree nuts", "milk") to the dataset's labels. Unknown values are kept. */
export function normaliseAllergens(input: readonly string[]): string[] {
  const out = new Set<string>();
  for (const raw of input) {
    const key = raw.trim().toLowerCase().replace(/[\s-]+/g, "_");
    if (!key || key === "none" || key === "na" || key === "n/a") continue;
    const name = correctSpelling(key);
    for (const label of SYNONYMS[name] ?? [name]) out.add(label);
  }
  return [...out].sort();
}

/** Dataset labels plus "fish", which the dataset never labels even on "Fish Fry". */
export function dishAllergens(dish: Pick<Dish, "name" | "allergens">): string[] {
  return /\bfish\b/i.test(dish.name) ? [...dish.allergens, "fish"] : dish.allergens;
}

export function dietAllows(diet: Diet, dish: Pick<Dish, "veg_type" | "jain_friendly">): boolean {
  switch (diet) {
    case "nonveg": return true;
    case "eggetarian": return dish.veg_type !== "nonveg";
    case "veg": return dish.veg_type === "veg";
    case "jain": return dish.veg_type === "veg" && dish.jain_friendly;
  }
}

export interface Violation {
  code: "DIET_CONFLICT" | "ALLERGEN_CONFLICT";
  message: string;
}

/** Every reason this dish is unsafe. An empty list is the only way into a cart. */
export function dishViolations(dish: Dish, diet: Diet, allergens: readonly string[]): Violation[] {
  const violations: Violation[] = [];
  if (!dietAllows(diet, dish)) {
    violations.push({ code: "DIET_CONFLICT", message: `${dish.name} does not fit the user's ${diet} diet.` });
  }
  const contains = dishAllergens(dish);
  for (const allergen of allergens) {
    if (contains.includes(allergen)) {
      violations.push({
        code: "ALLERGEN_CONFLICT",
        message: `${dish.name} contains ${allergen}, which the user is allergic to.`,
      });
    }
  }
  return violations;
}

/** Allergens no menu labels, such as sesame. Blocking them would block every dish, so the user must decide, knowing the risk. */
export const unlabelled = (allergens: readonly string[]) => allergens.filter((a) => !(KNOWN_ALLERGENS as readonly string[]).includes(a));

export function unlabelledWarning(allergens: readonly string[]): string {
  const names = unlabelled(allergens).map((a) => a.replaceAll("_", " ")).join(" or ");
  return names && `Menus do not label ${names}, so Twiggy cannot check these dishes for it. The user should ask the restaurant.`;
}

/** Why an order needs the user to say yes twice. */
export function secondConfirmationReasons(total: number, budget: number | null, allergens: readonly string[] = []): string[] {
  const reasons: string[] = [];
  const warning = unlabelledWarning(allergens);
  if (warning) reasons.push(warning);
  if (total > HIGH_VALUE_LIMIT) reasons.push(`The total ₹${total} is above ₹${HIGH_VALUE_LIMIT}.`);
  if (budget !== null && total > budget) reasons.push(`The total ₹${total} is above the user's ₹${budget} budget.`);
  return reasons;
}
