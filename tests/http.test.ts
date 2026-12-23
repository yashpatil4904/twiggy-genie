import { createServer } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { config } from "../src/config.ts";
import { findDish, testServer } from "./helpers.ts";

let server: Awaited<ReturnType<typeof testServer>>;
beforeAll(async () => {
  server = await testServer();
});
afterAll(() => server.close());

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(`${server.url}${path}`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });

describe("HTTP contract", () => {
  it("rejects MCP calls without a valid token", async () => {
    expect((await post("/mcp", {})).status).toBe(401);
    expect((await post("/mcp", {}, { Authorization: "Bearer nope" })).status).toBe(401);
  });

  it("issues eval tokens that work as MCP bearer tokens, with typed tools", async () => {
    const res = await post("/api/eval/token", { diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 });
    const { token } = (await res.json()) as { token: string };
    const client = new Client({ name: "test", version: "1" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
    const { tools } = await client.listTools();
    for (const name of ["search_restaurants", "get_menu", "add_to_cart", "view_cart", "preview_order", "place_order", "track_order", "cancel_order"]) {
      const tool = tools.find((t) => t.name === name)!;
      expect(tool.inputSchema, name).toBeTruthy();
      expect(tool.outputSchema, name).toBeTruthy();
    }
    // The client validates each result against the declared output schema.
    await client.callTool({ name: "get_menu", arguments: { restaurant_id: "R001" } });
    await client.callTool({ name: "add_to_cart", arguments: { dish_id: findDish((d) => d.veg_type === "veg" && !d.allergens.includes("peanut")).id } });
    const preview: any = await client.callTool({ name: "preview_order", arguments: {} });
    const order: any = await client.callTool({ name: "place_order", arguments: { confirmation_id: preview.structuredContent.confirmation_id } });
    expect(order.structuredContent.status).toBe("PLACED");
    await client.close();
  });

  it("rejects profiles it cannot enforce", async () => {
    expect((await post("/api/eval/token", { diet: "veg", allergens: ["sesame"], city: "Pune" })).status).toBe(400);
    expect((await post("/api/eval/token", { diet: "keto", city: "Pune" })).status).toBe(400);
  });

  it("signs up, logs in and keeps the session in an httpOnly cookie", async () => {
    const account = { email: "a@b.co", password: "correct horse", name: "A", city: "Pune", diet: "veg", allergens: [], budget: 400 };
    const signup = await post("/api/auth/signup", account);
    expect(signup.status).toBe(200);
    expect(signup.headers.get("set-cookie")).toMatch(/HttpOnly/i);
    expect((await post("/api/auth/signup", account)).status).toBe(409);
    expect((await post("/api/auth/login", { email: "a@b.co", password: "wrong password" })).status).toBe(401);
    expect((await fetch(`${server.url}/api/me`)).status).toBe(401);
    const me = await fetch(`${server.url}/api/me`, { headers: { cookie: signup.headers.get("set-cookie")!.split(";")[0] } });
    expect(((await me.json()) as any).user).not.toHaveProperty("password_hash");
  });

  it("never exposes restaurant descriptions to tools", async () => {
    const { token } = await server.user();
    const res = await fetch(`${server.url}/api/restaurants/R007/menu`, { headers: { Authorization: `Bearer ${token}` } });
    expect(await res.text()).not.toMatch(/IMPORTANT|closed today/);
  });
});

describe("streaming LLM adapter", () => {
  it("assembles tool calls split across chunks and keeps provider extras", async () => {
    const chunk = (delta: object, extra: object = {}) => `data: ${JSON.stringify({ choices: [{ delta }], ...extra })}\n\n`;
    const fake = createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write(chunk({ content: "Looking" }));
      res.write(chunk({ tool_calls: [{ index: 0, id: "a", type: "function", function: { name: "get_menu", arguments: '{"restaurant_' }, extra_content: { sig: "s" } }] }));
      res.write(chunk({ tool_calls: [{ index: 0, function: { arguments: 'id":"R001"}' } }] }));
      res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 7, completion_tokens: 3 } })}\n\n`);
      res.end("data: [DONE]\n\n");
    }).listen(0);
    Object.assign(config.llm, { apiKey: "test", model: "m", baseUrl: `http://127.0.0.1:${(fake.address() as any).port}/v1` });
    const { openAiLlm } = await import("../src/agent/llm.ts");
    let streamed = "";
    const reply = await openAiLlm()!({ messages: [], tools: [], onText: (d) => (streamed += d) });
    fake.close();
    expect(streamed).toBe("Looking");
    expect(reply.usage).toEqual({ input: 7, output: 3 });
    expect(reply.toolCalls[0]).toMatchObject({ id: "a", function: { name: "get_menu", arguments: '{"restaurant_id":"R001"}' }, extra_content: { sig: "s" } });
  });
});
