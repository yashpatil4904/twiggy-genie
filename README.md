# Twiggy Genie

Food ordering for AI assistants. One service with three parts:

- **Commerce API** (`/api`): restaurants, menus, carts, orders and an order-status simulator.
- **MCP server** (`/mcp`): Streamable HTTP, one bearer token per user.
- **Genie** (`/`): a web chat agent that orders through the same MCP tools.

Design notes are in [ARCHITECTURE.md](ARCHITECTURE.md).

## Run it

Needs Node 22 or newer. No database to install: without `DATABASE_URL` it uses embedded Postgres in `.data/`.

```bash
npm install
cp .env.example .env    # set LLM_API_KEY and LLM_MODEL for the Genie chat
npm run build
npm start               # http://localhost:3000
```

The Commerce API and MCP server work without an LLM key. Only the Genie chat needs one. Any OpenAI-compatible endpoint with tool calling works (Gemini, Groq, OpenRouter).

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

**Not yet run against a real model.** After `npm run eval`, paste `evals/results/latest.md` here.

Reading the numbers: some sample intents cannot be met by the dataset (for example, Pune has no biryani kitchen). The harness detects these and passes them only if Genie does not put a different dish forward as the answer.

## Deploy

`Dockerfile` and `render.yaml` are included. Set `DATABASE_URL` (Neon or Supabase) so data survives restarts, plus the three `LLM_*` variables. Chat sessions are held in memory, so run one instance.

## Settings

| Variable | Default | Meaning |
|---|---|---|
| `ENFORCE_OPEN_HOURS` | `true` | Also apply `open_hours` (IST). `is_open: false` always applies. Most restaurants open 10:00 to 23:00. |
| `CONFIRMATION_TTL_SECONDS` | `300` | Lifetime of a confirmation id |
| `SIM_STEP_SECONDS` | `20` | Time between order status changes |
| `EVAL_TOKEN_ENABLED` | `true` | `/api/eval/token` is public by design for the automated tests; turn off otherwise |
