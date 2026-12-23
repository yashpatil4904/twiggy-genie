import { readFileSync } from "node:fs";
import type { Db } from "./db.ts";

const load = (file: string) => JSON.parse(readFileSync(new URL(`../../data/${file}`, import.meta.url), "utf8"));

/** Idempotent: loads the dataset once, keeping the original ids. */
export async function seed(db: Db): Promise<void> {
  const [{ n }] = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM dishes");
  if (n > 0) return;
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
