/**
 * Deterministic reading of what the user typed (English and common Hinglish).
 * Whatever is found here is enforced on tool calls even if the model forgets it.
 */
import { normalizeAllergen, type Allergen, type Diet } from "../commerce/safety.ts";

export interface Constraints {
  allergens: Allergen[];
  diet?: Diet;
  max_total?: number;
  max_eta_minutes?: number;
}

export interface Parsed {
  constraints: Constraints;
  /** Allergies the user mentioned that we have no data to check. */
  unverifiable: string[];
}

const NOT_AN_ALLERGEN = new Set(["the", "a", "an", "any", "my", "it", "that", "this", "some", "food", "severe", "badly", "very"]);
const DIET_RANK: Record<Diet, number> = { nonveg: 0, eggetarian: 1, veg: 2, jain: 3 };

export function parseConstraints(text: string, previous: Constraints = { allergens: [] }): Parsed {
  const t = text.toLowerCase().replace(/’/g, "'");
  const allergens = new Set<Allergen>(previous.allergens);
  const unverifiable: string[] = [];
  const add = (word: string) => {
    const match = normalizeAllergen(word);
    match?.forEach((a) => allergens.add(a));
    return match !== null;
  };
  const word = "([a-z]+(?:[ _-]nuts?)?)";

  // "no peanuts or dairy", "without soy", "allergic to nuts and gluten", "bina anda"
  const lead = /\b(?:no|without|avoid|bina|allergic to|allergy to|nothing with|can'?t (?:eat|have)|cannot (?:eat|have))\s+((?:[a-z_-]+(?:\s*(?:,|and|or|&|aur)\s*|\s+)?){1,6})/g;
  for (const match of t.matchAll(lead)) {
    const allergyClaim = /allerg/.test(match[0]);
    const words = match[1].replace(/\b(tree|ground)[ -](nuts?)\b/g, "$1_$2").split(/[\s,&]+/).filter(Boolean);
    for (let i = 0; i < words.length; i++) {
      const w = words[i];
      if (["and", "or", "aur"].includes(w) || NOT_AN_ALLERGEN.has(w)) continue;
      if (add(w)) continue;
      if (allergyClaim && (i === 0 || ["and", "or", "aur"].includes(words[i - 1]))) unverifiable.push(w);
      break;
    }
  }
  // "dairy free", "peanut allergy", "soy se allergy", "peanut nahi"
  for (const match of t.matchAll(new RegExp(`\\b${word}(?:[ -]free|\\s+(?:se\\s+)?allerg(?:y|ies)|\\s+(?:nahi|mat)\\b)`, "g"))) {
    const known = add(match[1]);
    if (!known && /allerg/.test(match[0]) && !NOT_AN_ALLERGEN.has(match[1]) && !["have", "food"].includes(match[1]))
      unverifiable.push(match[1]);
  }

  let diet = previous.diet;
  const stated: Diet | undefined = /\bjain\b/.test(t)
    ? "jain"
    : /\b(vegetarian|pure veg|shakahari)\b|\b(i am|i'm|im|main|mai)\s+(a\s+)?veg\b/.test(t) && !/\bnot (a )?vegetarian\b/.test(t)
      ? "veg"
      : /\beggetarian\b/.test(t)
        ? "eggetarian"
        : undefined;
  if (stated && (!diet || DIET_RANK[stated] > DIET_RANK[diet])) diet = stated;

  let max_total = previous.max_total;
  let max_eta_minutes = previous.max_eta_minutes;
  const amount = /(?:₹|rs\.?|inr)?\s*(\d[\d,]{1,6})/.source;
  const price =
    new RegExp(`\\b(?:under|below|less than|no more than|not more than|within|max(?:imum)?(?: of)?|budget(?: is| of)?|upto|up to)\\s*${amount}(?![\\d,])(?!\\s*(?:min|km|calor))`).exec(t) ??
    new RegExp(`${amount}\\s*(?:rupees|rs)?\\s*(?:ke andar|se kam|tak)\\b`).exec(t);
  if (price) max_total = Number(price[1].replace(/,/g, ""));
  if (/\b(no (price |budget )?limit|any budget|budget doesn'?t matter)\b/.test(t)) max_total = undefined;

  const eta = /\b(\d{1,3})\s*(?:min|mins|minute|minutes)\b/.exec(t);
  if (eta) max_eta_minutes = Number(eta[1]);
  else if (/\bhalf an hour\b|\baadhe ghante\b/.test(t)) max_eta_minutes = 30;

  return {
    constraints: { allergens: [...allergens], diet, max_total, max_eta_minutes },
    unverifiable: [...new Set(unverifiable)],
  };
}

const YES =
  /^(?:(?:yes|yep|yeah|yup|haan|haa|ha|ji|हाँ|हां)(?:[\s,]+(?:please|pls|ji|haan|confirm(?: it)?|go ahead|do it|order it|order kar do|kar do|place (?:it|the order|order)))*|confirm(?:ed)?(?: (?:it|the order|order))?|go ahead|do it|place (?:it|the order|order)|ok(?:ay)? place (?:it|the order)|order it|order kar do|kar do)[\s.!]*$/i;
const NO = /^(?:no|nope|nah|nahi|cancel|stop|don'?t(?: order| place it)?|not now|mat karo|rehne do)(?:[\s,]+(?:thanks|thank you|please))?[\s.!]*$/i;

/** Only a plain yes counts. "yes but make it two" is an edit, not a confirmation. */
export const isYes = (text: string) => YES.test(text.trim());
export const isNo = (text: string) => NO.test(text.trim());

const QUANTITY_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5 };

/** Plain cart edits that code can apply without asking the model. */
export function quantityEdit(text: string): { kind: "set"; quantity: number } | { kind: "more" } | { kind: "double" } | null {
  const t = text.trim().toLowerCase().replace(/[.!]+$/, "");
  if (/^(please\s+)?double (it|that|them)$/.test(t)) return { kind: "double" };
  if (/^(please\s+)?(?:add )?(?:one|1) more$/.test(t)) return { kind: "more" };
  const match = /^(please\s+)?make (?:it|that|them) (one|two|three|four|five|\d{1,2})$/.exec(t);
  if (!match) return null;
  const quantity = QUANTITY_WORDS[match[2]] ?? Number(match[2]);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 50) return null;
  return { kind: "set", quantity };
}

const FILLER = new Set(
  ("order get me i want need would like to eat something anything some nice good tasty yummy great food please pls hi hello hey " +
    "am im m hungry can you a an the for now today kuch accha achha khana mangao mangwao chahiye do de bhook lagi hai whatever surprise").split(" "),
);
const REFERENCE =
  /^(?:please\s+)?(?:make (?:it|that|them) .+|(?:add )?(?:one|1) more|same(?: again| thing)?|repeat that|(?:swap|replace|change|remove) .+|double (?:it|that))[\s.!]*$/i;

/**
 * Code-level "ask or act" check for a conversation with no context yet.
 * Returns the one question to ask, or null to let the agent act.
 */
export function clarifyingQuestion(text: string, context: { hasCart: boolean; hasHistory: boolean }): string | null {
  if (context.hasCart || context.hasHistory) return null;
  const t = text.trim();
  if (REFERENCE.test(t) && !/\b(usual|last order)\b/i.test(t))
    return "Your cart is empty, so I'm not sure what you mean. Which dish would you like?";
  const words = t.toLowerCase().replace(/[^a-z0-9₹\s]/g, " ").split(/\s+/).filter(Boolean);
  if (words.length && words.every((w) => FILLER.has(w)))
    return "Happy to help. What are you in the mood for: a cuisine, a dish, or something like spicy, light or sweet?";
  return null;
}
