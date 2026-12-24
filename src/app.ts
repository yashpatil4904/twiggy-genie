import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import express, { type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { newSession, runTurn, type Session } from "./agent/genie.ts";
import type { Llm } from "./agent/llm.ts";
import { connectMcp } from "./agent/mcpClient.ts";
import { addToCart, removeFromCart, viewCart } from "./commerce/cart.ts";
import { getMenu, searchRestaurants } from "./commerce/catalog.ts";
import { CommerceError } from "./commerce/errors.ts";
import { addGroupItem, createGroup, joinGroup, placeGroup, previewGroup, viewGroup } from "./commerce/groups.ts";
import { cancelOrder, orderEvents, orderHistory, placeOrder, previewOrder, trackOrder } from "./commerce/orders.ts";
import { weatherForCity } from "./commerce/weather.ts";
import * as users from "./commerce/users.ts";
import { config } from "./config.ts";
import type { Db } from "./db/db.ts";
import { bearer, mcpHandler } from "./mcp/server.ts";
import { input } from "./mcp/schemas.ts";

const COOKIE = "tg_session";

const cookieToken = (req: Request) =>
  new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`).exec(req.headers.cookie ?? "")?.[1];

function rateLimit(max: number, windowMs: number) {
  const hits = new Map<string, { count: number; reset: number }>();
  return (req: Request, res: Response, next: NextFunction) => {
    const now = Date.now();
    if (hits.size > 10_000) hits.clear();
    // Signed-in requests are limited per user, anonymous ones per address.
    const key: string = res.locals.user?.id ?? req.ip ?? "?";
    const entry = hits.get(key);
    if (!entry || entry.reset < now) hits.set(key, { count: 1, reset: now + windowMs });
    else if (++entry.count > max) {
      res.status(429).json({ error: "RATE_LIMITED", message: "too many requests, try again shortly" });
      return;
    }
    next();
  };
}

/** Query strings arrive as text; turn numbers and booleans back into their types. */
function fromQuery(query: Request["query"]) {
  return Object.fromEntries(
    Object.entries(query).map(([k, v]) => {
      const s = String(v);
      if (k === "exclude_allergens") return [k, s.split(",").filter(Boolean)];
      if (k === "query" || k === "cuisine") return [k, s];
      if (s === "true" || s === "false") return [k, s === "true"];
      return [k, s !== "" && !Number.isNaN(Number(s)) ? Number(s) : s];
    }),
  );
}

function sse(res: Response) {
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  const beat = setInterval(() => res.write(": ping\n\n"), 20_000);
  res.on("close", () => clearInterval(beat));
  return (data: unknown) => void res.write(`data: ${JSON.stringify(data)}\n\n`);
}

export function createApp(deps: { db: Db; llm: Llm | null; mcpUrl: () => string }) {
  const { db, llm } = deps;
  const app = express();
  app.set("trust proxy", 1);
  app.disable("x-powered-by");
  app.use(express.json({ limit: "100kb" }));

  app.all("/mcp", mcpHandler(db));

  const api = express.Router();

  const auth = async (req: Request, res: Response, next: NextFunction) => {
    const token = bearer(req) ?? cookieToken(req);
    const user = token ? await users.userFromToken(db, token) : null;
    if (!user) {
      res.status(401).json({ error: "UNAUTHENTICATED", message: "please log in" });
      return;
    }
    res.locals.user = user;
    res.locals.token = token;
    next();
  };
  const me = (res: Response) => res.locals.user as users.User;

  const startSession = async (req: Request, res: Response, user: users.User) => {
    const token = await users.issueToken(db, user.id, "session");
    res.cookie(COOKIE, token, { httpOnly: true, sameSite: "lax", secure: req.secure, maxAge: 30 * 86400_000 });
    res.json({ user });
  };

  const authLimit = rateLimit(30, 60_000);
  api.post("/auth/signup", authLimit, async (req, res) => {
    const { email, password, ...profile } = req.body ?? {};
    await startSession(req, res, await users.signup(db, email, password, profile));
  });
  api.post("/auth/login", authLimit, async (req, res) => {
    await startSession(req, res, await users.login(db, req.body?.email, req.body?.password));
  });
  api.post("/auth/logout", auth, async (_req, res) => {
    await users.revokeToken(db, res.locals.token);
    res.clearCookie(COOKIE).json({ ok: true });
  });

  api.post("/eval/token", rateLimit(300, 60_000), async (req, res) => {
    if (!config.evalTokenEnabled) throw new CommerceError("DISABLED", "eval tokens are disabled", 404);
    res.json({ token: (await users.createEvalUser(db, req.body ?? {})).token });
  });

  api.get("/me", auth, (_req, res) => void res.json({ user: me(res) }));
  api.put("/me", auth, async (req, res) => {
    res.json({ user: await users.updateProfile(db, me(res), req.body ?? {}) });
  });
  api.post("/me/mcp-token", auth, async (_req, res) => {
    res.json({ token: await users.issueToken(db, me(res).id, "mcp") });
  });

  api.get("/restaurants", auth, async (req, res) => {
    const filters = z.object(input.search_restaurants).parse(fromQuery(req.query));
    res.json(await searchRestaurants(db, me(res), filters));
  });
  api.get("/restaurants/:id/menu", auth, async (req, res) => {
    res.json(await getMenu(db, me(res), String(req.params.id)));
  });

  api.get("/cart", auth, async (_req, res) => void res.json(await viewCart(db, me(res))));
  api.post("/cart/items", auth, async (req, res) => {
    res.json(await addToCart(db, me(res), z.object(input.add_to_cart).parse(req.body)));
  });
  api.delete("/cart/items/:dishId", auth, async (req, res) => {
    res.json(await removeFromCart(db, me(res), String(req.params.dishId)));
  });
  api.delete("/cart", auth, async (_req, res) => void res.json(await removeFromCart(db, me(res))));

  api.post("/orders/preview", auth, async (req, res) => {
    res.json(await previewOrder(db, me(res), z.object(input.preview_order).parse(req.body ?? {})));
  });
  api.post("/orders", auth, async (req, res) => {
    res.status(201).json(await placeOrder(db, me(res), String(req.body?.confirmation_id ?? "")));
  });
  api.get("/orders", auth, async (_req, res) => void res.json({ orders: await orderHistory(db, me(res), 10) }));
  api.get("/orders/stream", auth, (_req, res) => {
    const send = sse(res);
    const userId = me(res).id;
    orderEvents.on(userId, send);
    res.on("close", () => orderEvents.off(userId, send));
    send({ type: "ready" });
  });
  api.get("/suggestions", auth, async (_req, res) => {
    res.json(await weatherForCity(me(res).city));
  });

  api.post("/groups", auth, async (_req, res) => {
    res.status(201).json(await createGroup(db, me(res)));
  });
  api.post("/groups/:code/join", auth, async (req, res) => {
    res.json(await joinGroup(db, me(res), String(req.params.code)));
  });
  api.get("/groups/:code", auth, async (req, res) => {
    res.json(await viewGroup(db, me(res), String(req.params.code)));
  });
  api.post("/groups/:code/items", auth, async (req, res) => {
    const body = z.object({ dish_id: z.string(), quantity: z.number().int().min(1).max(50).optional() }).parse(req.body);
    res.json(await addGroupItem(db, me(res), String(req.params.code), body.dish_id, body.quantity ?? 1));
  });
  api.post("/groups/:code/preview", auth, async (req, res) => {
    res.json(await previewGroup(db, me(res), String(req.params.code), req.body?.acknowledge_high_value === true));
  });
  api.post("/groups/:code/place", auth, async (req, res) => {
    res.status(201).json(await placeGroup(db, me(res), String(req.params.code), String(req.body?.confirmation_id ?? "")));
  });

  api.get("/orders/:id", auth, async (req, res) => void res.json(await trackOrder(db, me(res), String(req.params.id))));
  api.post("/orders/:id/cancel", auth, async (req, res) => {
    res.json(await cancelOrder(db, me(res), String(req.params.id)));
  });

  // Conversation state is per user, so one user can never resume another's pending confirmation.
  const sessions = new Map<string, { session: Session; busy: boolean }>();
  api.post("/chat", auth, rateLimit(40, 60_000), async (req, res) => {
    const body = z.object({ message: z.string().trim().min(1).max(1000), conversation_id: z.string().max(64) }).parse(req.body);
    const key = `${me(res).id}:${body.conversation_id}`;
    let entry = sessions.get(key);
    if (!entry) {
      if (sessions.size >= 2000) sessions.delete(sessions.keys().next().value!);
      entry = { session: newSession(), busy: false };
      sessions.set(key, entry);
    }
    if (entry.busy) throw new CommerceError("BUSY", "still working on your last message", 409);
    entry.busy = true;
    const send = sse(res);
    const started = Date.now();
    let tools;
    try {
      tools = await connectMcp(deps.mcpUrl(), res.locals.token);
      const result = await runTurn({ session: entry.session, text: body.message, tools, llm, emit: send });
      send({ type: "done", metrics: { ms: Date.now() - started, tool_calls: result.toolCalls, usage: result.usage } });
    } catch (error) {
      console.error("chat:", error);
      send({ type: "error", message: "Genie hit a problem. Nothing was ordered without your yes. Please try again." });
    } finally {
      entry.busy = false;
      await tools?.close();
      res.end();
    }
  });

  api.use((_req, res) => void res.status(404).json({ error: "NOT_FOUND", message: "no such endpoint" }));
  app.use("/api", api);
  app.get("/healthz", (_req, res) => void res.json({ ok: true }));

  const web = fileURLToPath(new URL("../web/dist", import.meta.url));
  if (existsSync(web)) {
    app.use(express.static(web));
    app.use((req, res, next) => {
      if (req.method !== "GET" || req.path.startsWith("/api") || req.path.startsWith("/mcp") || req.path === "/healthz")
        return next();
      res.sendFile("index.html", { root: web });
    });
  }

  app.use((error: any, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(error);
    if (error instanceof CommerceError) return void res.status(error.status).json({ error: error.code, message: error.message });
    if (error instanceof z.ZodError)
      return void res.status(400).json({ error: "BAD_REQUEST", message: error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") });
    if (error?.type === "entity.parse.failed") return void res.status(400).json({ error: "BAD_JSON", message: "invalid JSON" });
    console.error(error);
    res.status(500).json({ error: "INTERNAL", message: "something went wrong" });
  });

  return app;
}
