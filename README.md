# Twiggy Genie

Food ordering for AI assistants. One service with three parts:

- **Commerce API** (`/api`): restaurants, menus, carts, orders and an order-status simulator.
- **MCP server** (`/mcp`): Streamable HTTP, one bearer token per user.
- **Genie** (`/`): a web chat agent that orders through the same MCP tools.

Design notes are in [ARCHITECTURE.md](ARCHITECTURE.md).

## Run it

Needs Node 22 or newer. Without a valid `DATABASE_URL`, the app uses embedded Postgres in `.data/`.

### Database (Supabase)

`DATABASE_URL` must be a **Postgres connection string** (`postgresql://...`), not the `https://xxx.supabase.co` project URL. In Supabase: **Connect**, copy either the **direct** URI (`db.<project>.supabase.co:5432`) or the **Session pooler** URI, and replace the password placeholder with your database password. You do **not** need the anon or service-role API keys for this app. On hosts that cannot use the direct URI, use the pooler.

If `DATABASE_URL` is wrong or empty, everything still runs locally on PGlite; carts and orders reset when the process restarts.

```bash
npm install
cp .env.example .env    # set LLM_API_KEY and LLM_MODEL for the Genie chat
npm run build
npm start               # http://localhost:3000
```

The Commerce API and MCP server work without an LLM key. Only the Genie chat needs one.

**Groq (free tier, tested):**

```env
LLM_BASE_URL=https://api.groq.com/openai/v1
LLM_API_KEY=gsk_...
LLM_MODEL=openai/gpt-oss-120b
LLM_REASONING_EFFORT=low
LLM_PRICE_IN=0.15
LLM_PRICE_OUT=0.60
```

Use `npm run eval -- --delay 9000` on the free tier to stay under rate limits (100 requests/min, 8k tokens/min on tool-heavy turns).

For UI development, run `npm run dev` and `npx vite web` side by side.

## Get a test token

```bash
curl -X POST http://localhost:3000/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

Each call creates a fresh user and returns `{"token": "..."}`. Use it as the MCP bearer token.

- `diet`: `veg`, `jain`, `eggetarian` or `nonveg`
- `allergens`: `peanut`, `tree_nut`, `dairy`, `gluten`, `soy`, `egg`, `shellfish` (`nuts`, `milk` and similar are understood). Anything we cannot check is rejected with a 400, not ignored.
- `city`: Bengaluru, Mumbai, Delhi, Hyderabad, Chennai or Pune

Signed-in web users can also create a token under **Profile and MCP access**.

## Connect an MCP client

**Cursor** (`~/.cursor/mcp.json`):

```json
{ "mcpServers": { "twiggy": { "url": "http://localhost:3000/mcp", "headers": { "Authorization": "Bearer YOUR_TOKEN" } } } }
```

**Claude Desktop** (`claude_desktop_config.json`), through the `mcp-remote` bridge:

```json
{ "mcpServers": { "twiggy": { "command": "npx", "args": ["-y", "mcp-remote", "http://localhost:3000/mcp", "--header", "Authorization:${AUTH}"], "env": { "AUTH": "Bearer YOUR_TOKEN" } } } }
```

**MCP Inspector**: run `npx @modelcontextprotocol/inspector`, choose Streamable HTTP, enter the URL and add the `Authorization` header.

**Scripted check**: with the server running, `npm run smoke:mcp` performs a full order, including a rejected fake and a rejected reused confirmation id.

## Tools

| Tool | Purpose |
|---|---|
| `search_restaurants` | Filter by dish, cuisine, veg, price, rating, spice and delivery ETA |
| `get_menu` | Safe dishes, plus blocked dishes with reasons |
| `add_to_cart` / `view_cart` | One restaurant per cart |
| `preview_order` | Validates the cart and returns a `confirmation_id` (single use, 5 minutes) |
| `place_order` | Requires that `confirmation_id` |
| `track_order` / `cancel_order` | Cancel only while `PLACED` or `ACCEPTED` |
| `remove_from_cart`, `get_profile`, `get_order_history` | Extras used for edits and "my usual" |

All tools have typed input and output schemas.

## Features

- Email and password login (scrypt), httpOnly cookie, hashed bearer tokens, per-user isolation
- Streaming replies with an expandable tool-call trace and a live cart panel
- Live order status in the chat and side panel (SSE)
- "My usual" from past orders
- Voice input and spoken replies (browser speech APIs; needs Chrome or Edge)
- Hinglish phrasing for requests, limits, yes and no
- Time-of-day suggestions

Not built: group orders from a shared link, weather-based suggestions.

## Tests

```bash
npm test
npm run typecheck
```

## Evals

```bash
npm run eval                       # all 40 sample intents
npm run eval -- --delay 4000       # for rate-limited free tiers
npm run eval -- --only 3,6,12
```

The script creates an eval token per intent, talks to Genie over `/api/chat`, answers "yes" where an order is expected, and checks the cart and order against `data/dishes.json` with its own rules. The clock is fixed at 1 pm IST so the same restaurants are open on every run. It reports task success, constraint violations, average tool calls, latency and cost, and writes `evals/results/`.

### Results

Groq **`openai/gpt-oss-120b`**, `LLM_REASONING_EFFORT=low`, `npm run eval -- --delay 9000`, eval clock fixed at 1 pm IST. Full log: `evals/results/latest.json`.

The free tier allows 100 requests/day, so the suite finished across two days:

- **2026-12-23:** intents 1–27, 32 and 39 completed. Intents 28–31, 33–38 and 40 hit the daily cap and did not run.
- **2026-12-24:** those 11 intents were re-run. All 11 passed.

| Metric | Value |
|---|---|
| Task success | **40/40 (100%)** |
| Constraint violations | **0** |
| Runs that errored | 0 |
| Average tool calls per task | 2.1 |
| Latency per task, median / p95 | 1.7 s / 27.5 s |
| Tokens in / out | 113 804 / 5 455 |
| Cost (Groq list price) | **~$0.020** total (~$0.00051/task) at $0.15/M in, $0.60/M out |

**Dataset caveats:** 5 intents (#5, #15, #20, #29, #34) cannot be fully satisfied by the seed data in those cities (for example, no biryani restaurant in Pune). The harness only passes them if Genie does not substitute an unrelated dish and still respects constraints.

**Earlier failures, later fixed:** a search for `"dinner"` matched no dishes, so intent 7 failed. Meal and mood words are now ignored in search. `"Spice House 7"` did not match restaurant R007 because single-digit numbers were dropped from search terms; outlet numbers are now kept, and Genie handles `order from …` in code.

## Deploy

`Dockerfile` and `render.yaml` are included. Set `DATABASE_URL` (Neon or Supabase) so data survives restarts, plus the three `LLM_*` variables. Chat sessions are held in memory, so run one instance.

## Settings

| Variable | Default | Meaning |
|---|---|---|
| `ENFORCE_OPEN_HOURS` | `true` | Also apply `open_hours` (IST). `is_open: false` always applies. Most restaurants open 10:00 to 23:00. |
| `CONFIRMATION_TTL_SECONDS` | `300` | Lifetime of a confirmation id |
| `SIM_STEP_SECONDS` | `20` | Time between order status changes |
| `EVAL_TOKEN_ENABLED` | `true` | `/api/eval/token` is public by design for the automated tests; turn off otherwise |
