import { randomBytes } from "node:crypto";
import { config } from "../config.ts";
import type { Db, Queryable } from "../db/db.ts";
import { getRestaurant, publicDish, type Dish } from "./catalog.ts";
import { CommerceError } from "./errors.ts";
import { distanceKm, etaMinutes } from "./geo.ts";
import { isOpenNow } from "./hours.ts";
import { dishViolations } from "./safety.ts";
import { getUser, newId, sha256, type User } from "./users.ts";

interface GroupRow {
  id: string;
  code: string;
  host_user_id: string;
  restaurant_id: string | null;
  status: "OPEN" | "PLACED" | "CANCELLED";
}

async function loadGroup(db: Queryable, code: string): Promise<GroupRow> {
  const [group] = await db.query<GroupRow>("SELECT id, code, host_user_id, restaurant_id, status FROM groups WHERE code = $1", [
    code,
  ]);
  if (!group) throw new CommerceError("GROUP_NOT_FOUND", "no group order with that link", 404);
  return group;
}

async function requireMember(db: Queryable, group: GroupRow, userId: string) {
  const [row] = await db.query("SELECT 1 FROM group_members WHERE group_id = $1 AND user_id = $2", [group.id, userId]);
  if (!row) throw new CommerceError("NOT_IN_GROUP", "join this group order first", 403);
}

export async function createGroup(db: Db, host: User) {
  const code = randomBytes(5).toString("base64url");
  const id = newId("grp");
  await db.tx(async (q) => {
    await q.query("INSERT INTO groups (id, code, host_user_id, status) VALUES ($1,$2,$3,'OPEN')", [id, code, host.id]);
    await q.query("INSERT INTO group_members (group_id, user_id) VALUES ($1,$2)", [id, host.id]);
  });
  return viewGroup(db, host, code);
}

export async function joinGroup(db: Db, user: User, code: string) {
  const group = await loadGroup(db, code);
  if (group.status !== "OPEN") throw new CommerceError("GROUP_CLOSED", "this group order is no longer open", 409);
  const host = await getUser(db, group.host_user_id);
  if (host.city !== user.city)
    throw new CommerceError("OUT_OF_DELIVERY_AREA", `this group order is in ${host.city}, you are in ${user.city}`);
  await db.query("INSERT INTO group_members (group_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING", [group.id, user.id]);
  return viewGroup(db, user, code);
}

export async function viewGroup(db: Queryable, user: User, code: string) {
  const group = await loadGroup(db, code);
  await requireMember(db, group, user.id);
  const host = await getUser(db, group.host_user_id);
  const members = await db.query<{ user_id: string; name: string; diet: string }>(
    `SELECT u.id AS user_id, u.name, u.diet FROM group_members m JOIN users u ON u.id = m.user_id WHERE m.group_id = $1 ORDER BY u.name`,
    [group.id],
  );
  const rows = await db.query<Dish & { quantity: number; user_id: string; member_name: string }>(
    `SELECT d.*, i.quantity, i.user_id, u.name AS member_name
     FROM group_items i JOIN dishes d ON d.id = i.dish_id JOIN users u ON u.id = i.user_id
     WHERE i.group_id = $1 ORDER BY u.name, d.id`,
    [group.id],
  );
  const restaurant = group.restaurant_id ? await getRestaurant(db, group.restaurant_id) : null;
  const items = rows.map((row) => ({
    ...publicDish(row),
    quantity: row.quantity,
    line_total: row.price * row.quantity,
    added_by: row.member_name,
    added_by_id: row.user_id,
  }));
  const total = items.reduce((sum, item) => sum + item.line_total, 0);
  const eta = restaurant
    ? etaMinutes(Math.max(0, ...rows.map((row) => row.prep_minutes)), distanceKm(host.lat, host.lng, restaurant.lat, restaurant.lng))
    : null;
  return {
    code: group.code,
    status: group.status,
    host_name: host.name,
    is_host: group.host_user_id === user.id,
    restaurant_id: restaurant?.id ?? null,
    restaurant_name: restaurant?.name ?? null,
    members,
    items,
    total,
    eta_minutes: eta,
    delivery_address: host.address,
  };
}

export async function addGroupItem(db: Db, user: User, code: string, dishId: string, quantity = 1) {
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > config.maxQuantity)
    throw new CommerceError("BAD_QUANTITY", `quantity must be between 1 and ${config.maxQuantity}`);
  await db.tx(async (q) => {
    const group = await loadGroup(q, code);
    await requireMember(q, group, user.id);
    if (group.status !== "OPEN") throw new CommerceError("GROUP_CLOSED", "this group order is no longer open", 409);
    const [dish] = await q.query<Dish>("SELECT * FROM dishes WHERE id = $1", [dishId]);
    if (!dish) throw new CommerceError("DISH_NOT_FOUND", `no dish with id ${dishId}`, 404);
    const restaurant = await getRestaurant(q, dish.restaurant_id);
    const host = await getUser(q, group.host_user_id);
    if (restaurant.city !== host.city)
      throw new CommerceError("OUT_OF_DELIVERY_AREA", `${restaurant.name} does not deliver to ${host.city}`);
    if (!isOpenNow(restaurant)) throw new CommerceError("RESTAURANT_CLOSED", `${restaurant.name} is closed and cannot take orders`);
    if (group.restaurant_id && group.restaurant_id !== restaurant.id)
      throw new CommerceError("CART_HAS_OTHER_RESTAURANT", "this group order is locked to another restaurant", 409);
    // Each friend is checked against their own diet and allergens, not the host's.
    const problems = dishViolations(dish, { diets: [user.diet], allergens: user.allergens });
    if (problems.length) throw new CommerceError("UNSAFE_DISH", `${dish.name} is blocked: ${problems.join(", ")}`, 422);
    if (!group.restaurant_id)
      await q.query("UPDATE groups SET restaurant_id = $2 WHERE id = $1 AND restaurant_id IS NULL", [group.id, restaurant.id]);
    await q.query(
      `INSERT INTO group_items (group_id, user_id, dish_id, quantity) VALUES ($1,$2,$3,$4)
       ON CONFLICT (group_id, user_id, dish_id) DO UPDATE SET quantity = group_items.quantity + EXCLUDED.quantity`,
      [group.id, user.id, dish.id, quantity],
    );
  });
  return viewGroup(db, user, code);
}

function groupSnapshot(view: Awaited<ReturnType<typeof viewGroup>>) {
  return sha256(JSON.stringify([view.restaurant_id, view.items.map((i) => [i.added_by_id, i.dish_id, i.quantity, i.price]), view.total, view.delivery_address]));
}

export async function previewGroup(db: Db, user: User, code: string, acknowledgeHighValue = false) {
  const group = await loadGroup(db, code);
  if (group.host_user_id !== user.id) throw new CommerceError("NOT_HOST", "only the host can check out", 403);
  if (group.status !== "OPEN") throw new CommerceError("GROUP_CLOSED", "this group order is no longer open", 409);
  const view = await viewGroup(db, user, code);
  if (!view.items.length || !view.restaurant_id) throw new CommerceError("EMPTY_CART", "the group cart is empty");
  const restaurant = await getRestaurant(db, view.restaurant_id);
  if (!isOpenNow(restaurant)) throw new CommerceError("RESTAURANT_CLOSED", `${restaurant.name} is closed and cannot take orders`);

  if (view.total > config.highValueLimit && !acknowledgeHighValue) {
    return {
      status: "needs_high_value_acknowledgement" as const,
      confirmation_id: null,
      message: `This group order is ₹${view.total}, above ₹${config.highValueLimit}. Confirm the amount, then preview again.`,
      group: view,
    };
  }

  const confirmationId = `cnf_${randomBytes(18).toString("base64url")}`;
  const expiresAt = new Date(Date.now() + config.confirmationTtlSeconds * 1000).toISOString();
  await db.query(
    "INSERT INTO group_confirmations (id_hash, group_id, user_id, cart_hash, total, expires_at) VALUES ($1,$2,$3,$4,$5,$6)",
    [sha256(confirmationId), group.id, user.id, groupSnapshot(view), view.total, expiresAt],
  );
  return { status: "ready" as const, confirmation_id: confirmationId, expires_at: expiresAt, group: view };
}

export async function placeGroup(db: Db, user: User, code: string, confirmationId: string) {
  const orderId = await db.tx(async (q) => {
    const group = await loadGroup(q, code);
    if (group.host_user_id !== user.id) throw new CommerceError("NOT_HOST", "only the host can place this order", 403);
    const [claimed] = await q.query<{ cart_hash: string }>(
      `UPDATE group_confirmations SET used_at = now()
       WHERE id_hash = $1 AND group_id = $2 AND user_id = $3 AND used_at IS NULL AND expires_at > now()
       RETURNING cart_hash`,
      [sha256(String(confirmationId ?? "")), group.id, user.id],
    );
    if (!claimed)
      throw new CommerceError("INVALID_CONFIRMATION", "confirmation id is missing, unknown, expired or already used", 409);
    const view = await viewGroup(q, user, code);
    if (groupSnapshot(view) !== claimed.cart_hash)
      throw new CommerceError("CART_CHANGED", "the group cart changed after the preview", 409);
    if (!view.items.length || !view.restaurant_id) throw new CommerceError("EMPTY_CART", "the group cart is empty");

    const id = newId("ord");
    await q.query(
      `INSERT INTO orders (id, user_id, restaurant_id, status, total, eta_minutes, address, next_transition_at)
       VALUES ($1,$2,$3,'PLACED',$4,$5,$6, now() + make_interval(secs => $7))`,
      [id, user.id, view.restaurant_id, view.total, view.eta_minutes, view.delivery_address, config.simStepSeconds],
    );
    const merged = new Map<string, { name: string; price: number; quantity: number }>();
    for (const item of view.items) {
      const prev = merged.get(item.dish_id);
      merged.set(item.dish_id, { name: item.name, price: item.price, quantity: (prev?.quantity ?? 0) + item.quantity });
    }
    for (const [dishId, item] of merged) {
      await q.query("INSERT INTO order_items (order_id, dish_id, name, price, quantity) VALUES ($1,$2,$3,$4,$5)", [
        id, dishId, item.name, item.price, item.quantity,
      ]);
    }
    await q.query("INSERT INTO order_events (order_id, status) VALUES ($1,'PLACED')", [id]);
    await q.query("UPDATE groups SET status = 'PLACED' WHERE id = $1", [group.id]);
    return id;
  });
  const { trackOrder } = await import("./orders.ts");
  return trackOrder(db, user, orderId);
}
