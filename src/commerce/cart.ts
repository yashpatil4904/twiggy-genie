import { config } from "../config.ts";
import type { Db, Queryable } from "../db/db.ts";
import { getRestaurant, limitsFor, publicDish, type Dish, type ExtraLimits, type Restaurant } from "./catalog.ts";
import { CommerceError } from "./errors.ts";
import { distanceKm, etaMinutes } from "./geo.ts";
import { isOpenNow } from "./hours.ts";
import { dishViolations, normalizeAllergens, type Diet } from "./safety.ts";
import type { User } from "./users.ts";

interface CartRow {
  restaurant_id: string | null;
  extra_allergens: string[];
  extra_diet: Diet | null;
}

async function loadCart(db: Queryable, userId: string) {
  const [cart] = await db.query<CartRow>(
    "SELECT restaurant_id, extra_allergens, extra_diet FROM carts WHERE user_id = $1",
    [userId],
  );
  const items = await db.query<Dish & { quantity: number }>(
    "SELECT d.*, c.quantity FROM cart_items c JOIN dishes d ON d.id = c.dish_id WHERE c.user_id = $1 ORDER BY d.id",
    [userId],
  );
  return { cart: cart ?? { restaurant_id: null, extra_allergens: [], extra_diet: null }, items };
}

const cartLimits = (user: User, cart: CartRow) =>
  limitsFor(user, { diet: cart.extra_diet ?? undefined, exclude_allergens: cart.extra_allergens });

export async function viewCart(db: Queryable, user: User) {
  const { cart, items } = await loadCart(db, user.id);
  const restaurant: Restaurant | null =
    items.length && cart.restaurant_id ? await getRestaurant(db, cart.restaurant_id) : null;
  const lines = items.map((d) => ({ ...publicDish(d), quantity: d.quantity, line_total: d.price * d.quantity }));
  const total = lines.reduce((sum, l) => sum + l.line_total, 0);
  const eta = restaurant
    ? etaMinutes(
        Math.max(...items.map((d) => d.prep_minutes)),
        distanceKm(user.lat, user.lng, restaurant.lat, restaurant.lng),
      )
    : null;

  const warnings: string[] = [];
  const limits = cartLimits(user, cart);
  for (const d of items) {
    const problems = dishViolations(d, limits);
    if (problems.length) warnings.push(`${d.name}: ${problems.join(", ")}`);
  }
  if (restaurant && !isOpenNow(restaurant)) warnings.push(`${restaurant.name} is closed right now`);
  if (total > user.budget) warnings.push(`total ₹${total} is above your default budget of ₹${user.budget}`);
  if (total > config.highValueLimit) warnings.push(`high value order: above ₹${config.highValueLimit}`);

  return {
    restaurant_id: restaurant?.id ?? null,
    restaurant_name: restaurant?.name ?? null,
    items: lines,
    total,
    eta_minutes: eta,
    delivery_address: user.address,
    excluded_allergens: [...new Set(limits.allergens)],
    diets_applied: [...new Set(limits.diets)],
    warnings,
  };
}
export type CartView = Awaited<ReturnType<typeof viewCart>>;

export interface AddToCart extends ExtraLimits {
  dish_id: string;
  restaurant_id?: string;
  quantity?: number;
  /** true: the quantity replaces the current one instead of adding to it. */
  set_quantity?: boolean;
  /** true: empty a cart from another restaurant first. */
  replace_cart?: boolean;
}

export async function addToCart(db: Db, user: User, input: AddToCart) {
  const quantity = input.quantity ?? 1;
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > config.maxQuantity)
    throw new CommerceError("BAD_QUANTITY", `quantity must be between 1 and ${config.maxQuantity}`);
  const extra = normalizeAllergens(input.exclude_allergens ?? []);
  if (extra.unknown.length)
    throw new CommerceError("BAD_ALLERGEN", `cannot check these allergens: ${extra.unknown.join(", ")}`);

  await db.tx(async (q) => {
    const [dish] = await q.query<Dish>("SELECT * FROM dishes WHERE id = $1", [input.dish_id]);
    if (!dish) throw new CommerceError("DISH_NOT_FOUND", `no dish with id ${input.dish_id}`, 404);
    if (input.restaurant_id && input.restaurant_id !== dish.restaurant_id)
      throw new CommerceError("DISH_NOT_AT_RESTAURANT", `${dish.id} is not on the menu of ${input.restaurant_id}`);
    const restaurant = await getRestaurant(q, dish.restaurant_id);
    if (restaurant.city !== user.city)
      throw new CommerceError("OUT_OF_DELIVERY_AREA", `${restaurant.name} is in ${restaurant.city}, you are in ${user.city}`);
    if (!isOpenNow(restaurant))
      throw new CommerceError("RESTAURANT_CLOSED", `${restaurant.name} is closed and cannot take orders`);

    await q.query("INSERT INTO carts (user_id) VALUES ($1) ON CONFLICT DO NOTHING", [user.id]);
    let { cart, items } = await loadCart(q, user.id);
    if (items.length && cart.restaurant_id !== restaurant.id && !input.replace_cart) {
      throw new CommerceError(
        "CART_HAS_OTHER_RESTAURANT",
        "the cart holds items from another restaurant; pass replace_cart=true to start a new cart",
        409,
      );
    }
    const fresh = !items.length || cart.restaurant_id !== restaurant.id || input.replace_cart === true;
    if (fresh) {
      await q.query("DELETE FROM cart_items WHERE user_id = $1", [user.id]);
      items = [];
      cart = { restaurant_id: restaurant.id, extra_allergens: [], extra_diet: null };
    }

    const merged: CartRow = {
      restaurant_id: restaurant.id,
      extra_allergens: [...new Set([...cart.extra_allergens, ...extra.allergens])],
      extra_diet: stricterDiet(cart.extra_diet, input.diet),
    };
    const limits = cartLimits(user, merged);
    for (const d of [dish, ...items]) {
      const problems = dishViolations(d, limits);
      if (problems.length)
        throw new CommerceError("UNSAFE_DISH", `${d.name} is blocked: ${problems.join(", ")}`, 422);
    }

    const current = items.find((i) => i.id === dish.id)?.quantity ?? 0;
    const next = input.set_quantity ? quantity : current + quantity;
    if (next > config.maxQuantity)
      throw new CommerceError("BAD_QUANTITY", `at most ${config.maxQuantity} of one dish`);
    await q.query(
      "UPDATE carts SET restaurant_id=$2, extra_allergens=$3, extra_diet=$4, updated_at=now() WHERE user_id=$1",
      [user.id, merged.restaurant_id, merged.extra_allergens, merged.extra_diet],
    );
    await q.query(
      `INSERT INTO cart_items (user_id, dish_id, quantity) VALUES ($1,$2,$3)
       ON CONFLICT (user_id, dish_id) DO UPDATE SET quantity = EXCLUDED.quantity`,
      [user.id, dish.id, next],
    );
  });
  return viewCart(db, user);
}

function stricterDiet(a: Diet | null, b?: Diet): Diet | null {
  const rank: Record<Diet, number> = { nonveg: 0, eggetarian: 1, veg: 2, jain: 3 };
  if (!b) return a;
  return !a || rank[b] > rank[a] ? b : a;
}

export async function removeFromCart(db: Db, user: User, dishId?: string) {
  await db.tx(async (q) => {
    if (dishId) await q.query("DELETE FROM cart_items WHERE user_id = $1 AND dish_id = $2", [user.id, dishId]);
    else await q.query("DELETE FROM cart_items WHERE user_id = $1", [user.id]);
    const [{ n }] = await q.query<{ n: number }>("SELECT count(*)::int AS n FROM cart_items WHERE user_id = $1", [user.id]);
    if (n === 0) await q.query("DELETE FROM carts WHERE user_id = $1", [user.id]);
  });
  return viewCart(db, user);
}
