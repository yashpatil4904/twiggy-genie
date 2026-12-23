import { z } from "zod";
import { ALLERGENS, DIETS } from "../commerce/safety.ts";

const excludeAllergens = z
  .array(z.string())
  .optional()
  .describe(`Extra allergens to avoid for this request (${ALLERGENS.join(", ")}). The profile's allergens always apply.`);
const diet = z.enum(DIETS).optional().describe("Extra diet restriction for this request. Can only tighten the profile diet.");
const dishId = z.string().describe("Dish id such as D0001");

export const input = {
  search_restaurants: {
    query: z.string().optional().describe("Dish or restaurant words, e.g. 'paneer biryani'"),
    cuisine: z.string().optional().describe("South Indian, North Indian, Chinese, Biryani, Street Food, Healthy, Desserts or Seafood"),
    veg_only: z.boolean().optional(),
    max_price: z.number().positive().optional().describe("Maximum price of one dish in rupees"),
    min_rating: z.number().min(0).max(5).optional(),
    max_eta_minutes: z.number().positive().optional().describe("Maximum delivery time: prep plus travel"),
    min_spice: z.number().int().min(0).max(5).optional().describe("3 or more is spicy"),
    max_spice: z.number().int().min(0).max(5).optional(),
    sort: z.enum(["rating", "eta", "price"]).optional(),
    limit: z.number().int().min(1).max(20).optional(),
    exclude_allergens: excludeAllergens,
    diet,
  },
  get_menu: { restaurant_id: z.string().describe("Restaurant id such as R001"), exclude_allergens: excludeAllergens, diet },
  add_to_cart: {
    dish_id: dishId,
    restaurant_id: z.string().optional(),
    quantity: z.number().int().min(1).max(50).optional().describe("Defaults to 1"),
    set_quantity: z.boolean().optional().describe("true: set the quantity to this number instead of adding to it"),
    replace_cart: z.boolean().optional().describe("true: empty a cart from another restaurant first"),
    exclude_allergens: excludeAllergens,
    diet,
  },
  remove_from_cart: { dish_id: dishId.optional().describe("Omit to empty the whole cart") },
  view_cart: {},
  preview_order: {
    max_total: z.number().positive().optional().describe("The user's price limit for the whole order, in rupees"),
    max_eta_minutes: z.number().positive().optional().describe("The user's delivery time limit"),
    acknowledge_high_value: z
      .boolean()
      .optional()
      .describe("Set only after the user explicitly agreed to an amount above ₹2,000"),
  },
  place_order: { confirmation_id: z.string().describe("The id returned by preview_order") },
  track_order: { order_id: z.string().optional().describe("Omit for the most recent order") },
  cancel_order: { order_id: z.string() },
  get_profile: {},
  get_order_history: { limit: z.number().int().min(1).max(20).optional() },
};

const dish = z.object({
  dish_id: z.string(),
  restaurant_id: z.string(),
  name: z.string(),
  price: z.number(),
  veg_type: z.enum(["veg", "egg", "nonveg"]),
  jain_friendly: z.boolean(),
  spice_level: z.number(),
  allergens: z.array(z.string()),
  rating: z.number(),
  eta_minutes: z.number().optional(),
});

const cart = {
  restaurant_id: z.string().nullable(),
  restaurant_name: z.string().nullable(),
  items: z.array(dish.extend({ quantity: z.number(), line_total: z.number() })),
  total: z.number(),
  eta_minutes: z.number().nullable(),
  delivery_address: z.string(),
  excluded_allergens: z.array(z.string()),
  diets_applied: z.array(z.string()),
  warnings: z.array(z.string()),
};

const order = {
  order_id: z.string(),
  status: z.enum(["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED"]),
  restaurant_id: z.string(),
  restaurant_name: z.string(),
  items: z.array(z.object({ dish_id: z.string(), name: z.string(), price: z.number(), quantity: z.number() })),
  total: z.number(),
  eta_minutes: z.number(),
  delivery_address: z.string(),
  placed_at: z.string(),
  history: z.array(z.object({ status: z.string(), at: z.string() })),
  can_cancel: z.boolean(),
};

export const output = {
  search_restaurants: {
    city: z.string(),
    total_matches: z.number(),
    restaurants: z.array(
      z.object({
        restaurant_id: z.string(),
        name: z.string(),
        cuisine: z.string(),
        rating: z.number(),
        price_band: z.number(),
        distance_km: z.number(),
        eta_minutes: z.number(),
        matching_dishes: z.array(dish),
      }),
    ),
    hidden_for_safety: z.record(z.string(), z.number()),
  },
  get_menu: {
    restaurant_id: z.string(),
    name: z.string(),
    cuisine: z.string(),
    rating: z.number(),
    delivers_to_you: z.boolean(),
    open_now: z.boolean(),
    dishes: z.array(dish),
    blocked_dishes: z.array(z.object({ dish_id: z.string(), name: z.string(), reasons: z.array(z.string()) })),
  },
  add_to_cart: cart,
  remove_from_cart: cart,
  view_cart: cart,
  preview_order: {
    status: z.enum(["ready", "needs_high_value_acknowledgement"]),
    confirmation_id: z.string().nullable(),
    expires_at: z.string().nullable(),
    message: z.string(),
    cart: z.object(cart),
  },
  place_order: order,
  track_order: order,
  cancel_order: order,
  get_profile: {
    name: z.string(),
    city: z.string(),
    address: z.string(),
    diet: z.enum(DIETS),
    allergens: z.array(z.string()),
    budget: z.number(),
  },
  get_order_history: { orders: z.array(z.object(order)) },
};

export type ToolName = keyof typeof input;
