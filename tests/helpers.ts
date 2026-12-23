import { clock } from "../src/commerce/hours.ts";
import { createEvalUser, type ProfileInput } from "../src/commerce/users.ts";
import { startServer } from "../src/server.ts";
import type { Llm } from "../src/agent/llm.ts";
import dishes from "../data/dishes.json" with { type: "json" };
import restaurants from "../data/restaurants.json" with { type: "json" };

export { dishes, restaurants };

/** 1pm IST, so restaurant opening hours don't depend on when the tests run. */
export const freezeAtLunch = () => {
  clock.now = () => new Date("2026-12-23T07:30:00Z");
};

export async function testServer(llm: Llm | null = null) {
  freezeAtLunch();
  const server = await startServer({ port: 0, dbDir: "memory://", llm, simulate: false });
  const user = (profile: Partial<ProfileInput> = {}) =>
    createEvalUser(server.db, { diet: "nonveg", city: "Bengaluru", allergens: [], budget: 500, ...profile });
  return { ...server, user };
}

export const isOpen = (id: string) => restaurants.find((r) => r.id === id)!.is_open;
export const cityOf = (id: string) => restaurants.find((r) => r.id === id)!.city;

export const findDish = (match: (d: (typeof dishes)[number]) => boolean, city = "Bengaluru") =>
  dishes.find((d) => cityOf(d.restaurant_id) === city && isOpen(d.restaurant_id) && match(d))!;
