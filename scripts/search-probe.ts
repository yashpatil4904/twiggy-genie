import { compact } from "../src/agent/genie.ts";
import { searchRestaurants } from "../src/commerce/catalog.ts";
import { clock } from "../src/commerce/hours.ts";
import { createEvalUser } from "../src/commerce/users.ts";
import { openDb } from "../src/db/db.ts";
import { seed } from "../src/db/seed.ts";

clock.now = () => new Date("2026-12-23T07:30:00Z");
const db = await openDb({ dir: "memory://probe" });
await seed(db);
const { user } = await createEvalUser(db, { diet: "nonveg", allergens: ["peanut"], city: "Bengaluru", budget: 500 });
const STOP = new Set(
  ("and the a an with for some something food foods dish dishes order meal meals breakfast lunch dinner snack snacks vegetarian jain spicy light tasty nice good").split(" "),
);
const q = "Spice House 7";
const terms = q.toLowerCase().split(/[^a-z]+/).filter((t) => t.length > 1 && !STOP.has(t));
console.log("terms", terms);
const rows = await db.query<{ id: string; name: string }>("SELECT id, name FROM restaurants WHERE city = $1", [user.city]);
for (const r of rows.filter((x) => x.name.includes("7") || x.id === "R007")) {
  const lowerName = r.name.toLowerCase();
  const nameMatch =
    terms.length > 0 &&
    (terms.every((t) => lowerName.includes(t)) ||
      (terms.some((t) => /^\d+$/.test(t)) &&
        terms.filter((t) => /^\d+$/.test(t) && new RegExp(`\\b${t}\\b`).test(lowerName)).length >= 1));
  console.log(r.id, r.name, "nameMatch", nameMatch);
}
const args = {
  diet: "nonveg" as const,
  exclude_allergens: ["peanut"],
  limit: 3,
  max_price: 500,
  min_rating: 3.5,
  query: "Spice House 7",
};
const r = await searchRestaurants(db, user, args);
console.log("with filters", r.total_matches, r.restaurants[0]?.restaurant_id, "dishes", r.restaurants[0]?.matching_dishes.length);
console.log("compact", JSON.stringify(compact(r)).slice(0, 400));
await db.close();