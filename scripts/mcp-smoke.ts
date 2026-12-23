/**
 * Drives a running server the way a real MCP client would.
 * Usage: npm run smoke:mcp -- [baseUrl]
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const base = process.argv[2] ?? "http://127.0.0.1:3000";
const res = await fetch(`${base}/api/eval/token`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 }),
});
const { token } = (await res.json()) as { token: string };

const client = new Client({ name: "smoke", version: "1.0.0" });
await client.connect(
  new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }),
);
console.log("tools:", (await client.listTools()).tools.map((t) => t.name).join(", "));

const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r: any = await client.callTool({ name, arguments: args });
  console.log(`\n> ${name} ${JSON.stringify(args)}${r.isError ? "  [error]" : ""}`);
  console.log(r.content[0].text.slice(0, 300));
  return r.isError ? null : r.structuredContent;
};

const search = await call("search_restaurants", { min_spice: 3, max_price: 300, max_eta_minutes: 45 });
const dish = search?.restaurants[0]?.matching_dishes[0];
if (!dish) throw new Error("no dish found (are restaurants open at this hour?)");
await call("get_menu", { restaurant_id: dish.restaurant_id });
await call("add_to_cart", { dish_id: dish.dish_id });
await call("view_cart");
await call("place_order", { confirmation_id: "made-up" });
const preview = await call("preview_order", { max_total: 300 });
const order = await call("place_order", { confirmation_id: preview.confirmation_id });
await call("place_order", { confirmation_id: preview.confirmation_id });
await call("track_order", { order_id: order.order_id });
await call("cancel_order", { order_id: order.order_id });
await client.close();
