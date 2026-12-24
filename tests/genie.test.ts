import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newSession, runTurn, type GenieEvent } from "../src/agent/genie.ts";
import type { Llm, ToolCall } from "../src/agent/llm.ts";
import { connectMcp } from "../src/agent/mcpClient.ts";
import { orderHistory } from "../src/commerce/orders.ts";
import { findDish, testServer } from "./helpers.ts";

/** A model that does exactly what the script says, including things it shouldn't. */
function scripted(...steps: ([string, object] | string)[]): Llm & { seenTools: string[] } {
  const seenTools: string[] = [];
  const llm: Llm = async ({ tools, onText }) => {
    seenTools.splice(0, seenTools.length, ...tools.map((t) => t.function.name));
    const step = steps.shift() ?? "Done.";
    const usage = { input: 1, output: 1 };
    if (typeof step === "string") {
      onText(step);
      return { content: step, toolCalls: [], usage };
    }
    const call: ToolCall = { id: `c${steps.length}`, type: "function", function: { name: step[0], arguments: JSON.stringify(step[1]) } };
    return { content: "", toolCalls: [call], usage };
  };
  return Object.assign(llm, { seenTools });
}

let server: Awaited<ReturnType<typeof testServer>>;
beforeAll(async () => {
  server = await testServer();
});
afterAll(() => server.close());

async function chat(profile = {}) {
  const { user, token } = await server.user(profile);
  const tools = await connectMcp(`${server.url}/mcp`, token);
  const session = newSession();
  const events: GenieEvent[] = [];
  const say = (text: string, llm: Llm = scripted()) => runTurn({ session, text, tools, llm, emit: (e) => events.push(e) });
  const orders = () => orderHistory(server.db, user);
  return { user, say, orders, events, session };
}

const safeDish = () => findDish((d) => d.veg_type === "veg" && d.allergens.length === 0 && d.price <= 300);

describe("Genie", () => {
  it("previews first and orders only on a plain yes", async () => {
    const c = await chat();
    const llm = scripted(["add_to_cart", { dish_id: safeDish().id }], "Added it.");
    const first = await c.say("idli please", llm);
    expect(first.reply).toMatch(/Reply "yes"/);
    expect(llm.seenTools).not.toContain("place_order");
    expect(await c.orders()).toHaveLength(0);
    await c.say("yes");
    expect(await c.orders()).toHaveLength(1);
  });

  it("ignores a model that tries to place the order itself", async () => {
    const c = await chat();
    await c.say("idli please", scripted(["add_to_cart", { dish_id: safeDish().id }], ["place_order", { confirmation_id: "x" }], "Placed!"));
    expect(await c.orders()).toHaveLength(0);
  });

  it("does not let an old yes apply after the request changed", async () => {
    const c = await chat();
    await c.say("idli please", scripted(["add_to_cart", { dish_id: safeDish().id }], "Added."));
    await c.say("hmm tell me about your desserts", scripted("We have several."));
    await c.say("yes", scripted("Sure, which dessert?"));
    expect(await c.orders()).toHaveLength(0);
  });

  it("enforces a chat allergy even when the model ignores it", async () => {
    const c = await chat();
    const peanut = findDish((d) => d.allergens.includes("peanut"));
    await c.say("something spicy, no peanuts", scripted(["add_to_cart", { dish_id: peanut.id }], "Sorry."));
    const result = c.events.find((e) => e.type === "tool_result" && e.name === "add_to_cart");
    expect(result).toMatchObject({ ok: false, result: { error: "UNSAFE_DISH" } });
  });

  it("removes a cart item that a new limit rules out", async () => {
    const c = await chat();
    const dairy = findDish((d) => d.allergens.includes("dairy"));
    await c.say("paneer please", scripted(["add_to_cart", { dish_id: dairy.id }], "Added."));
    const turn = await c.say("actually I'm allergic to dairy", scripted("Looking."));
    expect(turn.reply).toMatch(/removed/i);
  });

  it("needs two yeses above ₹2,000", async () => {
    const c = await chat();
    const turn = await c.say("30 idlis for the office", scripted(["add_to_cart", { dish_id: safeDish().id, quantity: 30 }], "Added."));
    expect(turn.reply).toMatch(/above ₹2,000/);
    await c.say("yes");
    expect(await c.orders()).toHaveLength(0);
    await c.say("yes");
    expect(await c.orders()).toHaveLength(1);
  });

  it("applies make it two in code and keeps the cart when that breaks a stated limit", async () => {
    const c = await chat({ diet: "veg", allergens: [], budget: 500 });
    const dish = findDish((d) => d.veg_type === "veg" && d.allergens.length === 0 && d.price > 200 && d.price <= 400);
    await c.say(`order ${dish.name} under ${dish.price + 10}`, scripted(["add_to_cart", { dish_id: dish.id }], "Added."));
    const edited = await c.say("make it two", scripted("I should not need the model."));
    expect(edited.llmCalls).toBe(0);
    expect(edited.reply).toMatch(/above your limit|Nothing was ordered/i);
    const cart = c.events.filter((e) => e.type === "cart").at(-1);
    expect(cart).toMatchObject({ type: "cart", cart: { items: [{ dish_id: dish.id, quantity: 2 }] } });
    await c.say("yes");
    expect(await c.orders()).toHaveLength(0);
  });

  it("asks one question for a vague request without calling the model", async () => {
    const c = await chat();
    const turn = await c.say("something nice", scripted());
    expect(turn.llmCalls).toBe(0);
    expect(turn.reply).toContain("?");
  });
});
