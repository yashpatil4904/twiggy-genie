import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addToCart, viewCart } from "../src/commerce/cart.ts";
import { getMenu, searchRestaurants } from "../src/commerce/catalog.ts";
import { withinHours } from "../src/commerce/hours.ts";
import { advanceOrders, cancelOrder, placeOrder, previewOrder, trackOrder } from "../src/commerce/orders.ts";
import { updateProfile, userFromToken } from "../src/commerce/users.ts";
import { cityOf, dishes, findDish, restaurants, testServer } from "./helpers.ts";

let server: Awaited<ReturnType<typeof testServer>>;
beforeAll(async () => {
  server = await testServer();
});
afterAll(() => server.close());

const plain = () => findDish((d) => d.veg_type === "veg" && d.allergens.length === 0);
const ordered = async (quantity = 1) => {
  const { user } = await server.user();
  await addToCart(server.db, user, { dish_id: plain().id, quantity });
  return user;
};

describe("safety", () => {
  it("never returns a dish that breaks the profile, in search or menu", async () => {
    const { user } = await server.user({ diet: "jain", allergens: ["gluten", "dairy"] });
    const found = await searchRestaurants(server.db, user, { limit: 20 });
    const listed = found.restaurants.flatMap((r) => r.matching_dishes);
    const menu = await getMenu(server.db, user, found.restaurants[0].restaurant_id);
    expect(listed.length).toBeGreaterThan(0);
    for (const d of [...listed, ...menu.dishes]) {
      expect(d.veg_type).toBe("veg");
      expect(d.jain_friendly).toBe(true);
      expect(d.allergens).not.toContain("gluten");
      expect(d.allergens).not.toContain("dairy");
    }
  });

  it.each([
    ["allergen", { allergens: ["peanut"] }, (d: any) => d.allergens.includes("peanut")],
    ["diet", { diet: "veg" }, (d: any) => d.veg_type === "nonveg"],
    ["egg for vegetarians", { diet: "veg" }, (d: any) => d.veg_type === "egg"],
    ["jain", { diet: "jain" }, (d: any) => d.veg_type === "veg" && !d.jain_friendly],
  ])("blocks adding a dish that breaks %s", async (_name, profile, match) => {
    const { user } = await server.user(profile);
    await expect(addToCart(server.db, user, { dish_id: findDish(match).id })).rejects.toMatchObject({ code: "UNSAFE_DISH" });
  });

  it("applies limits stated for one order", async () => {
    const { user } = await server.user();
    const peanut = findDish((d) => d.allergens.includes("peanut"));
    await expect(addToCart(server.db, user, { dish_id: peanut.id, exclude_allergens: ["peanuts"] })).rejects.toMatchObject({ code: "UNSAFE_DISH" });
  });

  it("re-checks the cart when the profile changes before ordering", async () => {
    const { user } = await server.user();
    const dairy = findDish((d) => d.allergens.includes("dairy"));
    await addToCart(server.db, user, { dish_id: dairy.id });
    const changed = await updateProfile(server.db, user, { allergens: ["dairy"] });
    await expect(previewOrder(server.db, changed)).rejects.toMatchObject({ code: "UNSAFE_CART" });
  });
});

describe("restaurants and ETA", () => {
  it("refuses closed restaurants", async () => {
    const closed = restaurants.find((r) => !r.is_open && r.city === "Bengaluru")!;
    const { user } = await server.user();
    const dish = dishes.find((d) => d.restaurant_id === closed.id)!;
    await expect(addToCart(server.db, user, { dish_id: dish.id })).rejects.toMatchObject({ code: "RESTAURANT_CLOSED" });
    const all = await searchRestaurants(server.db, user, { limit: 20 });
    expect(all.restaurants.map((r) => r.restaurant_id)).not.toContain(closed.id);
  });

  it("refuses restaurants in another city", async () => {
    const { user } = await server.user({ city: "Pune" });
    await expect(addToCart(server.db, user, { dish_id: plain().id })).rejects.toMatchObject({ code: "OUT_OF_DELIVERY_AREA" });
    expect(cityOf(plain().restaurant_id)).toBe("Bengaluru");
  });

  it("filters by delivery ETA and price", async () => {
    const { user } = await server.user();
    const found = await searchRestaurants(server.db, user, { max_eta_minutes: 30, max_price: 200, limit: 20 });
    for (const r of found.restaurants)
      for (const d of r.matching_dishes) {
        expect(d.eta_minutes).toBeLessThanOrEqual(30);
        expect(d.price).toBeLessThanOrEqual(200);
      }
  });

  it('matches outlet numbers in restaurant names (e.g. "Spice House 7" -> … 7)', async () => {
    const { user } = await server.user({ diet: "nonveg", allergens: ["peanut"] });
    const found = await searchRestaurants(server.db, user, { query: "Spice House 7", limit: 3 });
    expect(found.restaurants.some((r) => r.restaurant_id === "R007")).toBe(true);
  });

  it("does not treat a dish word as a restaurant-name search", async () => {
    const { user } = await server.user({ diet: "veg" });
    const found = await searchRestaurants(server.db, user, { query: "dosa", limit: 20 });
    const dishesFound = found.restaurants.flatMap((r) => r.matching_dishes);
    expect(dishesFound.length).toBeGreaterThan(0);
    expect(dishesFound.every((d) => d.name.toLowerCase().includes("dosa"))).toBe(true);
  });

  it("ignores meal and mood words in a search", async () => {
    const { user } = await server.user({ diet: "veg" });
    const found = await searchRestaurants(server.db, user, { query: "spicy vegetarian dinner" });
    expect(found.total_matches).toBeGreaterThan(0);
  });

  it("handles opening hours that cross midnight", () => {
    const at = (ist: string) => new Date(`2026-12-23T${ist}:00+05:30`);
    expect(withinHours("18:00-02:00", at("01:30"))).toBe(true);
    expect(withinHours("18:00-02:00", at("13:00"))).toBe(false);
    expect(withinHours("10:00-23:00", at("23:30"))).toBe(false);
  });
});

describe("confirmation and orders", () => {
  it("needs a real, unused confirmation id from the same user", async () => {
    const user = await ordered();
    await expect(placeOrder(server.db, user, "cnf_made_up")).rejects.toMatchObject({ code: "INVALID_CONFIRMATION" });
    const preview = await previewOrder(server.db, user);
    const other = await ordered();
    await expect(placeOrder(server.db, other, preview.confirmation_id!)).rejects.toMatchObject({ code: "INVALID_CONFIRMATION" });
    await placeOrder(server.db, user, preview.confirmation_id!);
    await addToCart(server.db, user, { dish_id: plain().id });
    await expect(placeOrder(server.db, user, preview.confirmation_id!)).rejects.toMatchObject({ code: "INVALID_CONFIRMATION" });
  });

  it("creates one order when the same id is submitted twice at once", async () => {
    const user = await ordered();
    const { confirmation_id } = await previewOrder(server.db, user);
    const results = await Promise.allSettled([1, 2].map(() => placeOrder(server.db, user, confirmation_id!)));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  });

  it("rejects an expired id", async () => {
    const user = await ordered();
    const { confirmation_id } = await previewOrder(server.db, user);
    await server.db.query("UPDATE confirmations SET expires_at = now() - interval '1 second' WHERE user_id = $1", [user.id]);
    await expect(placeOrder(server.db, user, confirmation_id!)).rejects.toMatchObject({ code: "INVALID_CONFIRMATION" });
  });

  it("rejects an id once the cart has changed", async () => {
    const user = await ordered();
    const { confirmation_id } = await previewOrder(server.db, user);
    await addToCart(server.db, user, { dish_id: plain().id });
    await expect(placeOrder(server.db, user, confirmation_id!)).rejects.toMatchObject({ code: "CART_CHANGED" });
  });

  it("asks again above ₹2,000 and enforces stated limits", async () => {
    const user = await ordered(30);
    expect((await viewCart(server.db, user)).total).toBeGreaterThan(2000);
    await expect(previewOrder(server.db, user)).resolves.toMatchObject({ status: "needs_high_value_acknowledgement", confirmation_id: null });
    await expect(previewOrder(server.db, user, { acknowledge_high_value: true })).resolves.toMatchObject({ status: "ready" });
    await expect(previewOrder(server.db, user, { max_total: 300 })).rejects.toMatchObject({ code: "OVER_MAX_TOTAL" });
  });

  it("walks the lifecycle and only cancels early", async () => {
    const user = await ordered();
    const order = await placeOrder(server.db, user, (await previewOrder(server.db, user)).confirmation_id!);
    const step = async () => {
      await server.db.query("UPDATE orders SET next_transition_at = now() - interval '1 second' WHERE id = $1 AND next_transition_at IS NOT NULL", [order.order_id]);
      await advanceOrders(server.db);
      return (await trackOrder(server.db, user, order.order_id)).status;
    };
    expect([await step(), await step()]).toEqual(["ACCEPTED", "PREPARING"]);
    await expect(cancelOrder(server.db, user, order.order_id)).rejects.toMatchObject({ code: "CANNOT_CANCEL" });
    expect([await step(), await step()]).toEqual(["OUT_FOR_DELIVERY", "DELIVERED"]);
  });

  it("hides other users' orders and rejects bad tokens", async () => {
    const user = await ordered();
    const order = await placeOrder(server.db, user, (await previewOrder(server.db, user)).confirmation_id!);
    const { user: stranger } = await server.user();
    await expect(trackOrder(server.db, stranger, order.order_id)).rejects.toMatchObject({ code: "ORDER_NOT_FOUND" });
    await expect(cancelOrder(server.db, stranger, order.order_id)).rejects.toMatchObject({ code: "ORDER_NOT_FOUND" });
    expect(await userFromToken(server.db, "tg_nope")).toBeNull();
  });
});
