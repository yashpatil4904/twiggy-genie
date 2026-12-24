import type { Queryable } from "../db/db.ts";
import { CommerceError } from "./errors.ts";
import { distanceKm, etaMinutes } from "./geo.ts";
import { isOpenNow } from "./hours.ts";
import { dishViolations, type Diet, type Limits } from "./safety.ts";
import type { User } from "./users.ts";

export interface Restaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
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
  veg_type: "veg" | "egg" | "nonveg";
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}

// description is deliberately not selected: it is untrusted text and nothing downstream needs it.
export const RESTAURANT_COLUMNS = "id, name, city, cuisine, lat, lng, rating, open_hours, is_open, price_band";

export interface ExtraLimits {
  diet?: Diet;
  exclude_allergens?: string[];
}

/** Profile limits plus anything stated for this request. Extras can only tighten. */
export function limitsFor(user: User, extra: ExtraLimits = {}): Limits {
  return {
    diets: [user.diet, ...(extra.diet ? [extra.diet] : [])],
    allergens: [...user.allergens, ...(extra.exclude_allergens ?? [])],
  };
}

export const publicDish = (d: Dish, eta?: number) => ({
  dish_id: d.id,
  restaurant_id: d.restaurant_id,
  name: d.name,
  price: d.price,
  veg_type: d.veg_type,
  jain_friendly: d.jain_friendly,
  spice_level: d.spice_level,
  allergens: d.allergens,
  rating: d.rating,
  ...(eta === undefined ? {} : { eta_minutes: eta }),
});

export interface SearchFilters extends ExtraLimits {
  query?: string;
  cuisine?: string;
  veg_only?: boolean;
  max_price?: number;
  min_rating?: number;
  max_eta_minutes?: number;
  min_spice?: number;
  max_spice?: number;
  sort?: "rating" | "eta" | "price";
  limit?: number;
}

const DISHES_PER_RESULT = 4;
// Words that describe the occasion or mood, not a dish. Models often put them in the query.
const STOP_WORDS = new Set(
  ("and the a an with for some something food foods dish dishes order meal meals breakfast lunch dinner snack snacks " +
    "vegetarian jain spicy light tasty nice good").split(" "),
);

export async function searchRestaurants(db: Queryable, user: User, f: SearchFilters) {
  const restaurants = await db.query<Restaurant>(`SELECT ${RESTAURANT_COLUMNS} FROM restaurants WHERE city = $1`, [user.city]);
  const dishes = await db.query<Dish>(
    "SELECT d.* FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE r.city = $1",
    [user.city],
  );
  const byRestaurant = Map.groupBy(dishes, (d) => d.restaurant_id);
  const limits = limitsFor(user, f);
  const terms = (f.query ?? "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => (t.length > 1 || /^\d$/.test(t)) && !STOP_WORDS.has(t));
  const cuisine = f.cuisine?.trim().toLowerCase();

  const hidden: Record<string, number> = {};
  const results = [];
  for (const r of restaurants) {
    if (!isOpenNow(r)) continue;
    if (cuisine && !r.cuisine.toLowerCase().includes(cuisine)) continue;
    if (f.min_rating !== undefined && r.rating < f.min_rating) continue;
    const km = distanceKm(user.lat, user.lng, r.lat, r.lng);
    const lowerName = r.name.toLowerCase();
    // One dish word such as "dosa" is not a restaurant search, even when a name is "Dosa Junction".
    // Restaurant search needs an outlet number or at least two words. A bare outlet number still
    // matches, which is how "Spice House 7" finds the outlet numbered 7.
    const restaurantQuery = terms.length >= 2 || (terms.length === 1 && /^\d+$/.test(terms[0]));
    const nameMatch =
      restaurantQuery &&
      (terms.every((t) => lowerName.includes(t)) ||
        (terms.some((t) => /^\d+$/.test(t)) &&
          terms.filter((t) => /^\d+$/.test(t) && new RegExp(`\\b${t}\\b`).test(lowerName)).length >= 1));

    const matches: { dish: Dish; eta: number; score: number }[] = [];
    const seen = new Set<string>();
    for (const d of byRestaurant.get(r.id) ?? []) {
      let score = 0;
      if (terms.length && !nameMatch) {
        const name = d.name.toLowerCase();
        const kind = r.cuisine.toLowerCase();
        // A word in the dish name counts double; a cuisine word such as "dessert" or "chinese" also matches.
        score = terms.reduce((n, t) => n + (name.includes(t) ? 2 : kind.includes(t) ? 1 : 0), 0);
        if (score === 0) continue;
      }
      if (f.veg_only && d.veg_type !== "veg") continue;
      if (f.max_price !== undefined && d.price > f.max_price) continue;
      if (f.min_spice !== undefined && d.spice_level < f.min_spice) continue;
      if (f.max_spice !== undefined && d.spice_level > f.max_spice) continue;
      const eta = etaMinutes(d.prep_minutes, km);
      if (f.max_eta_minutes !== undefined && eta > f.max_eta_minutes) continue;
      const problems = dishViolations(d, limits);
      if (problems.length) {
        problems.forEach((p) => (hidden[p] = (hidden[p] ?? 0) + 1));
        continue;
      }
      matches.push({ dish: d, eta, score });
    }
    if (!matches.length) continue;
    matches.sort((a, b) => b.score - a.score || b.dish.rating - a.dish.rating || a.dish.price - b.dish.price);
    const distinct = matches.filter((m) => !seen.has(m.dish.name) && seen.add(m.dish.name));
    results.push({
      restaurant_id: r.id,
      name: r.name,
      cuisine: r.cuisine,
      rating: r.rating,
      price_band: r.price_band,
      distance_km: Math.round(km * 10) / 10,
      eta_minutes: Math.min(...matches.map((m) => m.eta)),
      score: Math.max(...matches.map((m) => m.score)),
      min_price: Math.min(...matches.map((m) => m.dish.price)),
      matching_dishes: distinct.slice(0, DISHES_PER_RESULT).map((m) => publicDish(m.dish, m.eta)),
    });
  }

  const sort = f.sort ?? "rating";
  results.sort(
    (a, b) =>
      b.score - a.score ||
      (sort === "eta" ? a.eta_minutes - b.eta_minutes : sort === "price" ? a.min_price - b.min_price : b.rating - a.rating) ||
      a.eta_minutes - b.eta_minutes,
  );
  return {
    city: user.city,
    total_matches: results.length,
    restaurants: results.slice(0, Math.min(f.limit ?? 5, 20)).map(({ score, min_price, ...rest }) => rest),
    hidden_for_safety: hidden,
  };
}

export async function getRestaurant(db: Queryable, id: string): Promise<Restaurant> {
  const [r] = await db.query<Restaurant>(`SELECT ${RESTAURANT_COLUMNS} FROM restaurants WHERE id = $1`, [id]);
  if (!r) throw new CommerceError("RESTAURANT_NOT_FOUND", `no restaurant with id ${id}`, 404);
  return r;
}

/** The menu lists only safe dishes. Unsafe ones are reported separately so the agent can explain why. */
export async function getMenu(db: Queryable, user: User, restaurantId: string, extra: ExtraLimits = {}) {
  const r = await getRestaurant(db, restaurantId);
  const dishes = await db.query<Dish>("SELECT * FROM dishes WHERE restaurant_id = $1 ORDER BY id", [r.id]);
  const km = distanceKm(user.lat, user.lng, r.lat, r.lng);
  const limits = limitsFor(user, extra);
  const safe = [];
  const blocked = [];
  for (const d of dishes) {
    const problems = dishViolations(d, limits);
    if (problems.length) blocked.push({ dish_id: d.id, name: d.name, reasons: problems });
    else safe.push(publicDish(d, etaMinutes(d.prep_minutes, km)));
  }
  return {
    restaurant_id: r.id,
    name: r.name,
    cuisine: r.cuisine,
    rating: r.rating,
    delivers_to_you: r.city === user.city,
    open_now: isOpenNow(r),
    dishes: safe,
    blocked_dishes: blocked,
  };
}
