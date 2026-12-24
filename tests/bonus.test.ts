import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { suggestionFor } from "../src/commerce/weather.ts";
import { dishes, findDish, isOpen, testServer } from "./helpers.ts";

let server: Awaited<ReturnType<typeof testServer>>;
beforeAll(async () => {
  server = await testServer();
});
afterAll(() => server.close());

const call = (token: string, path: string, method = "GET", body?: unknown) =>
  fetch(`${server.url}/api${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });

describe("weather suggestions", () => {
  it("maps rain, heat and cold to different suggestions", () => {
    expect(suggestionFor(24, 2, 13).summary).toBe("rain");
    expect(suggestionFor(35, 0, 13).summary).toBe("hot");
    expect(suggestionFor(16, 0, 20).summary).toBe("cool");
  });
});

describe("group orders", () => {
  it("lets a friend add a dish and lets only the host place it", async () => {
    const host = await server.user({ diet: "veg", allergens: ["peanut"] });
    const friend = await server.user({ diet: "nonveg", allergens: [] });
    const created = await (await call(host.token, "/groups", "POST")).json();
    expect((await call(friend.token, `/groups/${created.code}/join`, "POST")).status).toBe(200);

    const veg = findDish((d) => d.veg_type === "veg" && !d.allergens.includes("peanut") && dishes.some((o) => o.restaurant_id === d.restaurant_id && o.veg_type === "nonveg"));
    const chicken = dishes.find((d) => d.restaurant_id === veg.restaurant_id && d.veg_type === "nonveg" && isOpen(d.restaurant_id))!;
    expect((await call(host.token, `/groups/${created.code}/items`, "POST", { dish_id: chicken.id })).status).toBe(422);
    expect((await call(friend.token, `/groups/${created.code}/items`, "POST", { dish_id: veg.id })).status).toBe(200);
    expect((await call(friend.token, `/groups/${created.code}/items`, "POST", { dish_id: chicken.id })).status).toBe(200);

    expect((await call(friend.token, `/groups/${created.code}/preview`, "POST", {})).status).toBe(403);
    const preview = await (await call(host.token, `/groups/${created.code}/preview`, "POST", {})).json();
    expect(preview.confirmation_id).toBeTruthy();
    const placed = await call(host.token, `/groups/${created.code}/place`, "POST", { confirmation_id: preview.confirmation_id });
    expect(placed.status).toBe(201);
    expect(((await placed.json()) as any).status).toBe("PLACED");
  });
});
