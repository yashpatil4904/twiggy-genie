import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { config } from "../config.ts";
import type { Db, Queryable } from "../db/db.ts";
import { viewCart, type CartView } from "./cart.ts";
import { getRestaurant } from "./catalog.ts";
import { CommerceError } from "./errors.ts";
import { isOpenNow } from "./hours.ts";
import { newId, sha256, type User } from "./users.ts";

export const orderEvents = new EventEmitter();
orderEvents.setMaxListeners(0);

const FLOW = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"] as const;
export type OrderStatus = (typeof FLOW)[number] | "CANCELLED";
const CANCELLABLE: OrderStatus[] = ["PLACED", "ACCEPTED"];

/** Hash of everything the user is agreeing to. Any change invalidates the confirmation. */
const snapshotHash = (cart: CartView) =>
  sha256(
    JSON.stringify([
      cart.restaurant_id,
      cart.items.map((i) => [i.dish_id, i.quantity, i.price]),
      cart.total,
      cart.delivery_address,
      cart.excluded_allergens,
      cart.diets_applied,
    ]),
  );

async function assertOrderable(db: Queryable, user: User): Promise<CartView> {
  const cart = await viewCart(db, user);
  if (!cart.items.length || !cart.restaurant_id) throw new CommerceError("EMPTY_CART", "the cart is empty");
  const restaurant = await getRestaurant(db, cart.restaurant_id);
  if (restaurant.city !== user.city)
    throw new CommerceError("OUT_OF_DELIVERY_AREA", `${restaurant.name} does not deliver to ${user.city}`);
  if (!isOpenNow(restaurant))
    throw new CommerceError("RESTAURANT_CLOSED", `${restaurant.name} is closed and cannot take orders`);
  // viewCart reports unsafe items as "<dish>: <reason>"; the other warnings have no colon.
  const unsafe = cart.warnings.filter((w) => /: (not |contains )/.test(w));
  if (unsafe.length) throw new CommerceError("UNSAFE_CART", `remove unsafe items first: ${unsafe.join("; ")}`, 422);
  return cart;
}

export interface PreviewOptions {
  max_total?: number;
  max_eta_minutes?: number;
  acknowledge_high_value?: boolean;
}

export async function previewOrder(db: Db, user: User, options: PreviewOptions = {}) {
  const cart = await assertOrderable(db, user);
  if (options.max_total !== undefined && cart.total > options.max_total)
    throw new CommerceError("OVER_MAX_TOTAL", `total ₹${cart.total} is above your limit of ₹${options.max_total}`, 422);
  if (options.max_eta_minutes !== undefined && cart.eta_minutes! > options.max_eta_minutes)
    throw new CommerceError(
      "OVER_MAX_ETA",
      `delivery takes about ${cart.eta_minutes} min, above your limit of ${options.max_eta_minutes}`,
      422,
    );

  if (cart.total > config.highValueLimit && !options.acknowledge_high_value) {
    return {
      status: "needs_high_value_acknowledgement" as const,
      confirmation_id: null,
      expires_at: null,
      message: `This order is ₹${cart.total}, above ₹${config.highValueLimit}. Ask the user to confirm the amount, then call preview_order again with acknowledge_high_value=true.`,
      cart,
    };
  }

  const confirmationId = `cnf_${randomBytes(18).toString("base64url")}`;
  const expiresAt = new Date(Date.now() + config.confirmationTtlSeconds * 1000).toISOString();
  await db.query(
    "INSERT INTO confirmations (id_hash, user_id, cart_hash, total, expires_at) VALUES ($1,$2,$3,$4,$5)",
    [sha256(confirmationId), user.id, snapshotHash(cart), cart.total, expiresAt],
  );
  return {
    status: "ready" as const,
    confirmation_id: confirmationId,
    expires_at: expiresAt,
    message: "Show this preview to the user. Call place_order only after they clearly say yes.",
    cart,
  };
}

export async function placeOrder(db: Db, user: User, confirmationId: string) {
  const orderId = await db.tx(async (q) => {
    // Claiming the row is atomic, so one confirmation can never create two orders.
    const [claimed] = await q.query<{ cart_hash: string }>(
      `UPDATE confirmations SET used_at = now()
       WHERE id_hash = $1 AND user_id = $2 AND used_at IS NULL AND expires_at > now()
       RETURNING cart_hash`,
      [sha256(String(confirmationId ?? "")), user.id],
    );
    if (!claimed)
      throw new CommerceError("INVALID_CONFIRMATION", "confirmation id is missing, unknown, expired or already used; call preview_order again", 409);
    const cart = await assertOrderable(q, user);
    if (snapshotHash(cart) !== claimed.cart_hash)
      throw new CommerceError("CART_CHANGED", "the cart changed after the preview; call preview_order again", 409);

    const id = newId("ord");
    await q.query(
      `INSERT INTO orders (id, user_id, restaurant_id, status, total, eta_minutes, address, next_transition_at)
       VALUES ($1,$2,$3,'PLACED',$4,$5,$6, now() + make_interval(secs => $7))`,
      [id, user.id, cart.restaurant_id, cart.total, cart.eta_minutes, cart.delivery_address, config.simStepSeconds],
    );
    for (const item of cart.items) {
      await q.query("INSERT INTO order_items (order_id, dish_id, name, price, quantity) VALUES ($1,$2,$3,$4,$5)", [
        id, item.dish_id, item.name, item.price, item.quantity,
      ]);
    }
    await q.query("INSERT INTO order_events (order_id, status) VALUES ($1,'PLACED')", [id]);
    await q.query("DELETE FROM carts WHERE user_id = $1", [user.id]);
    return id;
  });
  return trackOrder(db, user, orderId);
}

export async function trackOrder(db: Queryable, user: User, orderId?: string) {
  const [order] = await db.query<any>(
    `SELECT o.*, r.name AS restaurant_name FROM orders o JOIN restaurants r ON r.id = o.restaurant_id
     WHERE o.user_id = $1 AND ($2::text IS NULL OR o.id = $2) ORDER BY o.placed_at DESC LIMIT 1`,
    [user.id, orderId ?? null],
  );
  // Another user's order id looks exactly like a missing one.
  if (!order) throw new CommerceError("ORDER_NOT_FOUND", orderId ? `no order ${orderId}` : "you have no orders yet", 404);
  const items = await db.query<{ dish_id: string; name: string; price: number; quantity: number }>(
    "SELECT dish_id, name, price, quantity FROM order_items WHERE order_id = $1 ORDER BY dish_id",
    [order.id],
  );
  const history = await db.query<{ status: string; at: Date }>(
    "SELECT status, at FROM order_events WHERE order_id = $1 ORDER BY id",
    [order.id],
  );
  return {
    order_id: order.id as string,
    status: order.status as OrderStatus,
    restaurant_id: order.restaurant_id as string,
    restaurant_name: order.restaurant_name as string,
    items,
    total: order.total as number,
    eta_minutes: order.eta_minutes as number,
    delivery_address: order.address as string,
    placed_at: new Date(order.placed_at).toISOString(),
    history: history.map((h) => ({ status: h.status, at: new Date(h.at).toISOString() })),
    can_cancel: CANCELLABLE.includes(order.status),
  };
}

export async function orderHistory(db: Queryable, user: User, limit = 5) {
  const rows = await db.query<{ id: string }>(
    "SELECT id FROM orders WHERE user_id = $1 ORDER BY placed_at DESC LIMIT $2",
    [user.id, Math.min(limit, 20)],
  );
  const orders = [];
  for (const row of rows) orders.push(await trackOrder(db, user, row.id));
  return orders;
}

export async function cancelOrder(db: Db, user: User, orderId: string) {
  await db.tx(async (q) => {
    const updated = await q.query(
      `UPDATE orders SET status = 'CANCELLED', next_transition_at = NULL
       WHERE id = $1 AND user_id = $2 AND status = ANY($3) RETURNING id`,
      [orderId, user.id, CANCELLABLE],
    );
    if (!updated.length) {
      const order = await trackOrder(q, user, orderId);
      throw new CommerceError("CANNOT_CANCEL", `order is ${order.status} and can no longer be cancelled`, 409);
    }
    await q.query("INSERT INTO order_events (order_id, status) VALUES ($1,'CANCELLED')", [orderId]);
  });
  orderEvents.emit(user.id, { order_id: orderId, status: "CANCELLED" });
  return trackOrder(db, user, orderId);
}

/** One step of the order-status simulator. */
export async function advanceOrders(db: Db) {
  const due = await db.query<{ id: string; user_id: string; status: (typeof FLOW)[number] }>(
    "SELECT id, user_id, status FROM orders WHERE next_transition_at <= now() LIMIT 100",
  );
  for (const order of due) {
    const next = FLOW[FLOW.indexOf(order.status) + 1];
    const moved = await db.tx(async (q) => {
      const rows = await q.query(
        `UPDATE orders SET status = $3,
           next_transition_at = CASE WHEN $3 = 'DELIVERED' THEN NULL ELSE now() + make_interval(secs => $4) END
         WHERE id = $1 AND status = $2 RETURNING id`,
        [order.id, order.status, next, config.simStepSeconds],
      );
      if (rows.length) await q.query("INSERT INTO order_events (order_id, status) VALUES ($1,$2)", [order.id, next]);
      return rows.length > 0;
    });
    if (moved) orderEvents.emit(order.user_id, { order_id: order.id, status: next });
  }
}

export function startSimulator(db: Db, everyMs = 1000) {
  let busy = false;
  const timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      await advanceOrders(db);
    } catch (error) {
      console.error("order simulator:", error);
    } finally {
      busy = false;
    }
  }, everyMs);
  timer.unref();
  return () => clearInterval(timer);
}
