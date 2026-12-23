import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import type { Db, Queryable } from "../db/db.ts";
import { CommerceError } from "./errors.ts";
import { CITY_CENTRES, distanceKm, resolveCity } from "./geo.ts";
import { DIETS, normalizeAllergens, type Diet } from "./safety.ts";

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;
export const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
export const newId = (prefix: string) => `${prefix}_${randomBytes(9).toString("base64url")}`;

export interface User {
  id: string;
  email: string;
  name: string;
  city: string;
  address: string;
  lat: number;
  lng: number;
  diet: Diet;
  allergens: string[];
  budget: number;
  is_eval: boolean;
}

export interface ProfileInput {
  name?: string;
  city: string;
  address?: string;
  lat?: number;
  lng?: number;
  diet: string;
  allergens?: string[];
  budget?: number;
}

const COLUMNS = "id, email, name, city, address, lat, lng, diet, allergens, budget, is_eval";

function cleanProfile(input: ProfileInput) {
  const city = resolveCity(String(input.city ?? ""));
  if (!city) throw new CommerceError("BAD_CITY", `city must be one of ${Object.keys(CITY_CENTRES).join(", ")}`);
  const diet = String(input.diet ?? "").toLowerCase().replace("non-veg", "nonveg") as Diet;
  if (!DIETS.includes(diet)) throw new CommerceError("BAD_DIET", `diet must be one of ${DIETS.join(", ")}`);
  if (input.allergens !== undefined && !Array.isArray(input.allergens))
    throw new CommerceError("BAD_ALLERGEN", "allergens must be a list");
  const { allergens, unknown } = normalizeAllergens((input.allergens ?? []).map(String));
  if (unknown.length)
    throw new CommerceError("BAD_ALLERGEN", `we cannot check these allergens: ${unknown.join(", ")}`);
  const budget = Math.round(Number(input.budget ?? 500));
  if (!Number.isFinite(budget) || budget <= 0 || budget > 100000)
    throw new CommerceError("BAD_BUDGET", "budget must be a positive amount in rupees");

  const centre = CITY_CENTRES[city];
  const lat = Number(input.lat ?? centre.lat);
  const lng = Number(input.lng ?? centre.lng);
  if (!(distanceKm(lat, lng, centre.lat, centre.lng) <= 60))
    throw new CommerceError("BAD_LOCATION", `that location is outside our ${city} delivery area`);
  return {
    city, diet, allergens, budget, lat, lng,
    name: String(input.name ?? "Guest").slice(0, 80),
    address: String(input.address || `${city} city centre`).slice(0, 200),
  };
}

async function insertUser(db: Queryable, email: string, passwordHash: string | null, p: ReturnType<typeof cleanProfile>, isEval: boolean) {
  const [user] = await db.query<User>(
    `INSERT INTO users (id, email, password_hash, name, city, address, lat, lng, diet, allergens, budget, is_eval)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING ${COLUMNS}`,
    [newId("usr"), email, passwordHash, p.name, p.city, p.address, p.lat, p.lng, p.diet, p.allergens, p.budget, isEval],
  );
  return user;
}

export async function issueToken(db: Queryable, userId: string, kind: "session" | "mcp" | "eval", days = 30) {
  const token = `tg_${randomBytes(32).toString("base64url")}`;
  await db.query(
    "INSERT INTO tokens (token_hash, user_id, kind, expires_at) VALUES ($1,$2,$3, now() + make_interval(days => $4))",
    [sha256(token), userId, kind, days],
  );
  return token;
}

export async function userFromToken(db: Queryable, token: string): Promise<User | null> {
  const [user] = await db.query<User>(
    `SELECT ${COLUMNS.split(", ").map((c) => `u.${c}`).join(", ")}
     FROM tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash = $1 AND t.expires_at > now()`,
    [sha256(token)],
  );
  return user ?? null;
}

export const revokeToken = (db: Queryable, token: string) =>
  db.query("DELETE FROM tokens WHERE token_hash = $1", [sha256(token)]);

export async function signup(db: Db, email: string, password: string, profile: ProfileInput): Promise<User> {
  const mail = String(email ?? "").trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(mail) || mail.endsWith("@eval.local"))
    throw new CommerceError("BAD_EMAIL", "enter a valid email");
  if (typeof password !== "string" || password.length < 8)
    throw new CommerceError("WEAK_PASSWORD", "password must be at least 8 characters");
  const salt = randomBytes(16);
  const hash = `${salt.toString("hex")}:${(await scrypt(password, salt, 64)).toString("hex")}`;
  const cleaned = cleanProfile(profile);
  try {
    return await insertUser(db, mail, hash, cleaned, false);
  } catch (error) {
    if ((error as { code?: string }).code === "23505")
      throw new CommerceError("EMAIL_TAKEN", "an account with this email already exists", 409);
    throw error;
  }
}

export async function login(db: Db, email: string, password: string): Promise<User> {
  const [row] = await db.query<{ id: string; password_hash: string | null }>(
    "SELECT id, password_hash FROM users WHERE email = $1",
    [String(email ?? "").trim().toLowerCase()],
  );
  // Hash even when the user is missing so timing does not reveal which emails exist.
  const [saltHex, hashHex] = (row?.password_hash ?? `${"00".repeat(16)}:${"00".repeat(64)}`).split(":");
  const actual = await scrypt(String(password ?? ""), Buffer.from(saltHex, "hex"), 64);
  if (!row?.password_hash || !timingSafeEqual(actual, Buffer.from(hashHex, "hex")))
    throw new CommerceError("BAD_LOGIN", "wrong email or password", 401);
  return getUser(db, row.id);
}

export async function getUser(db: Queryable, id: string): Promise<User> {
  const [user] = await db.query<User>(`SELECT ${COLUMNS} FROM users WHERE id = $1`, [id]);
  return user;
}

export async function updateProfile(db: Queryable, user: User, patch: Partial<ProfileInput>): Promise<User> {
  const moved = patch.city !== undefined && resolveCity(patch.city) !== user.city;
  const p = cleanProfile({
    ...user,
    ...(moved ? { lat: undefined, lng: undefined, address: undefined } : {}),
    ...patch,
  });
  await db.query(
    "UPDATE users SET name=$2, city=$3, address=$4, lat=$5, lng=$6, diet=$7, allergens=$8, budget=$9 WHERE id=$1",
    [user.id, p.name, p.city, p.address, p.lat, p.lng, p.diet, p.allergens, p.budget],
  );
  return getUser(db, user.id);
}

/** A fresh, isolated user for automated tests. */
export async function createEvalUser(db: Db, profile: ProfileInput) {
  const user = await insertUser(db, `${newId("eval")}@eval.local`, null, cleanProfile(profile), true);
  return { user, token: await issueToken(db, user.id, "eval", 7) };
}
