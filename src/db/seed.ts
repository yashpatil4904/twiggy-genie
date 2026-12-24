import { randomBytes, scrypt as scryptCb } from "node:crypto";
import { readFileSync } from "node:fs";
import { promisify } from "node:util";
import type { Db } from "./db.ts";

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;

/** Documented demo accounts for the web app. Passwords are test fixtures, not production secrets. */
const DEMO_USERS = [
  { email: "asha@twiggy.test", name: "Asha", diet: "veg", allergens: ["peanut"], city: "Bengaluru" },
  { email: "rohan@twiggy.test", name: "Rohan", diet: "nonveg", allergens: [], city: "Bengaluru" },
] as const;

async function seedDemoUsers(db: Db) {
  for (const demo of DEMO_USERS) {
    const [existing] = await db.query("SELECT 1 FROM users WHERE email = $1", [demo.email]);
    if (existing) continue;
    const salt = randomBytes(16);
    const hash = `${salt.toString("hex")}:${(await scrypt("TwiggyDemo1!", salt, 64)).toString("hex")}`;
    await db.query(
      `INSERT INTO users (id, email, password_hash, name, city, address, lat, lng, diet, allergens, budget)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,500)`,
      [
        `usr_demo_${demo.email.split("@")[0]}`,
        demo.email,
        hash,
        demo.name,
        demo.city,
        `${demo.city} city centre`,
        demo.city === "Bengaluru" ? 12.9716 : 12.9716,
        77.5946,
        demo.diet,
        demo.allergens,
      ],
    );
  }
}

const load = (file: string) => JSON.parse(readFileSync(new URL(`../../data/${file}`, import.meta.url), "utf8"));

/** Idempotent: loads the dataset once, keeping the original ids. */
export async function seed(db: Db): Promise<void> {
  const [{ n }] = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM dishes");
  if (n === 0) {
    const restaurants = load("restaurants.json");
    const dishes = load("dishes.json");
    await db.tx(async (q) => {
      await q.query("INSERT INTO restaurants SELECT * FROM json_populate_recordset(NULL::restaurants, $1::json)", [
        JSON.stringify(restaurants),
      ]);
      await q.query("INSERT INTO dishes SELECT * FROM json_populate_recordset(NULL::dishes, $1::json)", [
        JSON.stringify(dishes),
      ]);
    });
  }
  await seedDemoUsers(db);
}
