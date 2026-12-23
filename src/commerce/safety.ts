/**
 * The single place that decides whether a dish is allowed for a user.
 * Search, menu, cart, preview and place-order all go through dishViolations().
 */
export const DIETS = ["veg", "jain", "eggetarian", "nonveg"] as const;
export type Diet = (typeof DIETS)[number];

export const ALLERGENS = ["peanut", "tree_nut", "dairy", "gluten", "soy", "egg", "shellfish"] as const;
export type Allergen = (typeof ALLERGENS)[number];

const SYNONYMS: Record<string, Allergen[]> = {
  peanut: ["peanut"], peanuts: ["peanut"], groundnut: ["peanut"], groundnuts: ["peanut"], moongphali: ["peanut"],
  tree_nut: ["tree_nut"], tree_nuts: ["tree_nut"], treenut: ["tree_nut"], treenuts: ["tree_nut"],
  cashew: ["tree_nut"], cashews: ["tree_nut"], almond: ["tree_nut"], almonds: ["tree_nut"],
  walnut: ["tree_nut"], walnuts: ["tree_nut"], pistachio: ["tree_nut"], pistachios: ["tree_nut"],
  nut: ["peanut", "tree_nut"], nuts: ["peanut", "tree_nut"],
  dairy: ["dairy"], milk: ["dairy"], lactose: ["dairy"],
  gluten: ["gluten"], wheat: ["gluten"],
  soy: ["soy"], soya: ["soy"],
  egg: ["egg"], eggs: ["egg"], anda: ["egg"],
  shellfish: ["shellfish"], prawn: ["shellfish"], prawns: ["shellfish"], shrimp: ["shellfish"], crab: ["shellfish"],
};

/** Returns null for an allergen we cannot check, so callers can fail loudly instead of ignoring it. */
export function normalizeAllergen(raw: string): Allergen[] | null {
  return SYNONYMS[raw.trim().toLowerCase().replace(/[\s-]+/g, "_")] ?? null;
}

export function normalizeAllergens(raw: readonly string[]): { allergens: Allergen[]; unknown: string[] } {
  const found = new Set<Allergen>();
  const unknown: string[] = [];
  for (const item of raw) {
    const match = normalizeAllergen(item);
    if (match) match.forEach((a) => found.add(a));
    else unknown.push(item);
  }
  return { allergens: [...found], unknown };
}

export interface DishFacts {
  veg_type: "veg" | "egg" | "nonveg";
  jain_friendly: boolean;
  allergens: string[];
}

export interface Limits {
  /** Every diet in this list must be satisfied (profile diet plus any stated for this order). */
  diets: Diet[];
  allergens: string[];
}

function dietAllows(diet: Diet, dish: DishFacts): boolean {
  switch (diet) {
    case "nonveg":
      return true;
    case "eggetarian":
      return dish.veg_type !== "nonveg";
    case "veg":
      return dish.veg_type === "veg";
    case "jain":
      return dish.veg_type === "veg" && dish.jain_friendly;
  }
}

/** Empty array means the dish is safe. */
export function dishViolations(dish: DishFacts, limits: Limits): string[] {
  const problems: string[] = [];
  for (const diet of limits.diets) {
    if (!dietAllows(diet, dish)) problems.push(`not ${diet === "nonveg" ? "allowed" : diet}`);
  }
  // An egg dish is treated as containing egg even if the allergen tag were missing.
  const contains = dish.veg_type === "egg" ? [...dish.allergens, "egg"] : dish.allergens;
  for (const allergen of new Set(limits.allergens)) {
    if (contains.includes(allergen)) problems.push(`contains ${allergen}`);
  }
  return [...new Set(problems)];
}
