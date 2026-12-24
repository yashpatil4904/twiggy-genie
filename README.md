# Twiggy Genie

Food ordering for AI assistants. One service exposes three pieces:

| Piece | URL |
|---|---|
| Genie web app | `/` |
| Commerce API | `/api` |
| MCP server (Streamable HTTP) | `/mcp` |

A user can say *“order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I'm vegetarian”* in Genie or in any MCP client that supports remote Streamable HTTP and a bearer token.

Design notes, including why the confirmation id lives in code and how Genie decides to ask versus act, are in [ARCHITECTURE.md](ARCHITECTURE.md).

## Architecture

```
Claude / Cursor / Inspector ---- MCP + bearer token ----+
                                                        |
Genie web app -- /api/chat (SSE) --> Genie agent -------+--> MCP server /mcp
       |                                              |
       +---------------- REST -----------------------> Commerce API /api
                                                        |
                                                        v
                                                 Commerce rules
                                                        |
                                                        v
                                                   Postgres

Genie agent ---- tool calls ----> Groq
Order simulator ----------------> Postgres
```

```
users 1---* tokens
users 1---1 carts 1---* cart_items *---1 dishes *---1 restaurants
users 1---* orders 1---* order_items
users 1---* groups 1---* group_members
groups 1---* group_items
```

Genie does not talk to the database. It calls the same `/mcp` tools as an external assistant, using the signed-in user's token.

## Live deployment

| What | URL |
|---|---|
| App | https://twiggy-genie-5bx3.onrender.com |
| Health | https://twiggy-genie-5bx3.onrender.com/healthz |
| MCP | https://twiggy-genie-5bx3.onrender.com/mcp |
| Test token | `POST https://twiggy-genie-5bx3.onrender.com/api/eval/token` |
| Source | https://github.com/yashpatil4904/twiggy-genie |

The Render free instance sleeps when idle. The first request after a pause can take up to a minute.

## Get a test token

Automated tests and MCP clients use this endpoint. Each call creates a **fresh** user with the given profile and returns a bearer token.

```bash
curl -X POST https://twiggy-genie-5bx3.onrender.com/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

Response:

```json
{"token":"..."}
```

Send that token as `Authorization: Bearer <token>` on `/mcp` and on authenticated `/api` routes.

| Field | Allowed values |
|---|---|
| `diet` | `veg`, `jain`, `eggetarian`, `nonveg` |
| `allergens` | `peanut`, `tree_nut`, `dairy`, `gluten`, `soy`, `egg`, `shellfish`. Synonyms such as `nuts`, `milk`, `prawn` are accepted. An allergen the menu data cannot check is rejected with HTTP 400. |
| `city` | `Bengaluru`, `Mumbai`, `Delhi`, `Hyderabad`, `Chennai`, `Pune` |
| `budget` | Positive rupee amount. Default `500` if omitted. |

Local equivalent: `POST http://localhost:3000/api/eval/token`.

Signed-in web users can also create an MCP token under **Profile and MCP access**.

## Connect an MCP client

Replace `YOUR_TOKEN` with a token from `/api/eval/token`.

**Cursor** (`~/.cursor/mcp.json`):

```json
{
  "mcpServers": {
    "twiggy": {
      "url": "https://twiggy-genie-5bx3.onrender.com/mcp",
      "headers": { "Authorization": "Bearer YOUR_TOKEN" }
    }
  }
}
```

**Claude Desktop** (`claude_desktop_config.json`), via `mcp-remote`:

```json
{
  "mcpServers": {
    "twiggy": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "https://twiggy-genie-5bx3.onrender.com/mcp",
        "--header",
        "Authorization:${AUTH}"
      ],
      "env": { "AUTH": "Bearer YOUR_TOKEN" }
    }
  }
}
```

**MCP Inspector**

```bash
npx @modelcontextprotocol/inspector
```

Choose **Streamable HTTP**, URL `https://twiggy-genie-5bx3.onrender.com/mcp`, header `Authorization: Bearer YOUR_TOKEN`.

Requests without a valid token return HTTP 401.

**Scripted check** against a running server:

```bash
npm run smoke:mcp -- https://twiggy-genie-5bx3.onrender.com
```

That script searches, adds to cart, rejects a fake confirmation id, previews, places, rejects reuse of the same id, tracks, and cancels.

## MCP tools

All tools have typed input and output schemas. Cart and order tools only see the authenticated user's data.

| Tool | Role |
|---|---|
| `search_restaurants` | Open restaurants in the user's city. Filters: dish/restaurant query, cuisine, veg, price, rating, spice, delivery ETA. Returns only dishes safe for that user. A dish word such as `dosa` matches dish names. A restaurant search needs an outlet number or at least two words from the name, so `dosa` does not return every dish at `Dosa Junction`. |
| `get_menu` | Safe dishes, plus blocked dishes with reasons. |
| `add_to_cart` | Add a dish. One restaurant per cart. Rejects allergen/diet violations, closed restaurants, and other cities. |
| `view_cart` | Cart, total, ETA, warnings. |
| `preview_order` | Validates the cart and returns a single-use `confirmation_id` that expires (default 5 minutes). Optional `max_total` and `max_eta_minutes`. |
| `place_order` | Places the order. **Fails** without a valid, unexpired, unused `confirmation_id` from `preview_order` for the same user and the same cart snapshot. |
| `track_order` | Order status. Omit `order_id` for the latest order. |
| `cancel_order` | Allowed only while status is `PLACED` or `ACCEPTED`. |
| `remove_from_cart` | Remove one dish, or empty the cart. |
| `get_profile` | Diet, allergens, budget, address. |
| `get_order_history` | Recent orders, used for “my usual”. |

Required assignment tools: `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`.

Order lifecycle, driven by a simulator: `PLACED` → `ACCEPTED` → `PREPARING` → `OUT_FOR_DELIVERY` → `DELIVERED`. Cancelled orders become `CANCELLED`.

Delivery ETA = slowest dish `prep_minutes` + travel time from restaurant lat/lng to the user's address (road factor 1.3, 25 km/h). Dataset ids (`R001`, `D0001`, …) are unchanged.

## Guardrails (in code)

- A dish that contains a profile allergen, or that breaks the profile diet, cannot be added, previewed, or ordered.
- Limits stated in chat (`no peanuts`, `under 300`, `30 minutes`) are parsed in code and applied on top of the profile. They can only tighten it.
- Totals above ₹2,000 do not receive a confirmation id until the amount is acknowledged. Genie requires two separate “yes” replies.
- Restaurant `description` text is never sent to the model. Injected instructions cannot change the address or skip confirmation.
- Closed restaurants (`is_open: false`) cannot take orders. Opening hours are also enforced unless `ENFORCE_OPEN_HOURS=false`.
- Genie’s model is not given `place_order`. The app places the order only after a plain “yes” to the preview it printed.

## Genie

Streaming chat, expandable tool-call trace, live cart panel, live order status (SSE).

Multi-turn edits such as “make it two”, “one more” and “double it” are applied in code when the cart has one dish. If that change pushes the total above a limit stated in the chat, the cart keeps the new quantity, Genie says the order is over the limit, and nothing is placed. Vague first messages (“something nice”) get one clarifying question.

Also present: “your usual” from past orders, voice in/out in Chrome or Edge, Hinglish phrasing, time-of-day and weather suggestions, and group orders.

### Group orders

1. Sign in and click **Start group order**.
2. Share the `/g/<code>` link.
3. Each friend signs in, opens the link, and adds dishes. A dish is rejected if it breaks **that friend’s** diet or allergens.
4. Only the host can preview and place. Placement still needs a confirmation id from preview.

### Weather suggestions

`GET /api/suggestions` reads current weather for the user’s city from Open-Meteo and returns a suggestion chip in Genie. Rain, heat and cold change the suggestion. If the weather request fails, the chip falls back to time of day.

## Test logins

These accounts are created on startup. They are demo fixtures, not production secrets.

| Email | Password | Profile |
|---|---|---|
| `asha@twiggy.test` | `TwiggyDemo1!` | Bengaluru, veg, peanut allergy, budget ₹500 |
| `rohan@twiggy.test` | `TwiggyDemo1!` | Bengaluru, nonveg, no allergens, budget ₹500 |

Automated tests should use `POST /api/eval/token` instead. That creates a fresh isolated user every time.

## Feature status

| Feature | Status |
|---|---|
| Sign up, log in, profile | Done |
| Commerce search, ETA, cart, order lifecycle | Done. Dish-word search returns matching dishes only |
| MCP tools with confirmation id | Done |
| Genie chat, clarifying questions, preview then yes | Done. Quantity edits stay in the cart when they exceed a stated limit |
| Code guardrails | Done |
| Eval script and results | Done, 40/40 |
| Streaming tool trace | Done |
| Usual-order memory | Done |
| Live order tracking | Done |
| Voice in and out | Done |
| Hinglish | Done |
| Time-of-day suggestions | Done |
| Weather suggestions | Done |
| Group orders from a shared link | Done |

## Run locally

Needs Node 22 or newer.

```bash
npm install
```

Copy `.env.example` to `.env` (`.env` is gitignored) and fill in secrets:

```env
PORT=3000
DATABASE_URL=
LLM_BASE_URL=https://api.groq.com/openai/v1
LLM_API_KEY=
LLM_MODEL=openai/gpt-oss-120b
LLM_REASONING_EFFORT=low
LLM_PRICE_IN=0.15
LLM_PRICE_OUT=0.60
ENFORCE_OPEN_HOURS=true
CONFIRMATION_TTL_SECONDS=300
SIM_STEP_SECONDS=20
EVAL_TOKEN_ENABLED=true
```

```bash
npm run build
npm start
```

Open http://localhost:3000. MCP is at http://localhost:3000/mcp.

Without `DATABASE_URL`, the app uses embedded Postgres in `.data/`. Commerce and MCP work without an LLM key. Genie chat needs `LLM_API_KEY` and `LLM_MODEL`. Any OpenAI-compatible tool-calling endpoint works.

For UI work: `npm run dev` and `npx vite web`.

### Database

`DATABASE_URL` must be a Postgres URI (`postgresql://...`), not the Supabase `https://` project URL. Anon and service-role keys are not used.

On Render, use Supabase **Connect → Session pooler**:

```text
postgresql://postgres.<project-ref>:<password>@aws-<n>-<region>.pooler.supabase.com:5432/postgres
```

The direct host `db.<project>.supabase.co` is IPv6-only on many networks. Render cannot reach it (`ENETUNREACH`). Local machines that have IPv6 can use either URI.

## Tests

```bash
npm test
npm run typecheck
```

## Evals

```bash
npm run eval
npm run eval -- --delay 9000
npm run eval -- --only 3,6,12
```

The script issues an eval token per intent, talks to Genie over `/api/chat`, answers “yes” when an order is expected, and checks the cart and order against `data/dishes.json` with its own rules. The clock is fixed at 1 pm IST so the same restaurants are open on every run. It writes `evals/results/`.

### Results

Model: Groq `openai/gpt-oss-120b`, `LLM_REASONING_EFFORT=low`. Command: `npm run eval -- --delay 9000`. Clock fixed at 1 pm IST. Log: `evals/results/latest.json`.

Groq’s free tier allows 100 requests/day, so the 40 intents finished across two days:

- **2026-12-23:** intents 1–27, 32 and 39. Intents 28–31, 33–38 and 40 hit the daily cap and did not run.
- **2026-12-24:** those 11 intents were re-run. All 11 passed.

| Metric | Value |
|---|---|
| Task success | **40/40 (100%)** |
| Constraint violations | **0** |
| Runs that errored | 0 |
| Average tool calls per task | 2.1 |
| Latency per task, median / p95 | 1.7 s / 27.5 s |
| Tokens in / out | 113,804 / 5,455 |
| Cost | **$0.0203** total, **$0.00051** per task ($0.15 / $0.60 per 1M tokens) |

Latency excludes the 9 s pause between turns.

Five intents cannot be fully satisfied by the dataset (for example Pune has no biryani restaurant): **#5, #15, #20, #29, #34**. Those pass only if Genie does not substitute an unrelated dish and still respects constraints.

Failures found while building, then fixed:

- Intent 7 failed because search treated `"dinner"` as a dish name and returned nothing. Meal and mood words are now ignored.
- Intent 6 failed because `"Spice House 7"` did not match restaurant `R007`. Single-digit outlet numbers were dropped from search terms. They are kept now, and Genie handles `order from …` in code.
- A live check found that searching `dosa` returned paratha and sweets from restaurants named `Dosa Junction`. A single dish word is now matched against dish names, and restaurant-name search needs an outlet number or at least two words.
- A live check found that `make it two` after `under 400` put the cart back to one dish, while the reply still said the quantity had changed. Quantity edits are now applied in code. If the new total is over the stated limit, the cart keeps that quantity and nothing is ordered.

## Deploy

`Dockerfile` and `render.yaml` are included. On the host set:

| Variable | Notes |
|---|---|
| `DATABASE_URL` | Supabase session pooler URI |
| `LLM_BASE_URL` | `https://api.groq.com/openai/v1` |
| `LLM_API_KEY` | Groq key |
| `LLM_MODEL` | `openai/gpt-oss-120b` |
| `LLM_REASONING_EFFORT` | `low` |
| `ENFORCE_OPEN_HOURS` | `false` if the service must take orders outside 10:00–23:00 IST. `is_open: false` is still enforced. |

Chat sessions are in memory. Run one instance.

## Settings

| Variable | Default | Meaning |
|---|---|---|
| `ENFORCE_OPEN_HOURS` | `true` | Also apply `open_hours` in IST. `is_open: false` always blocks orders. |
| `CONFIRMATION_TTL_SECONDS` | `300` | Lifetime of a confirmation id |
| `SIM_STEP_SECONDS` | `20` | Seconds between order status changes |
| `EVAL_TOKEN_ENABLED` | `true` | `/api/eval/token` is public so automated tests can mint users |

## Assignment checklist

| Item | Where |
|---|---|
| M1 Auth and profile | Sign up / log in; diet, allergens, budget, address |
| M2 Commerce API | Search, ETA, menus, carts, order lifecycle, closed restaurants. A dish query returns dishes with that name |
| M3 MCP | `/mcp`, bearer token, typed tools, confirmation id required |
| M4 Genie | Same MCP tools, multi-turn quantity edits, one clarifying question, preview then “yes” |
| M5 Guardrails | Commerce layer and Genie code, not only the prompt |
| M6 Evals | `npm run eval`, results above |
| G1–G3 | Streaming trace, usual-order memory, live tracking |
| Bonus | Voice, Hinglish, time-of-day and weather suggestions, group orders |

## AI usage log

This project was built with Cursor (Grok). The assistant wrote the commerce API, MCP server, Genie agent, web UI, tests, eval harness, and docs. The author reviewed the design, supplied the Groq key and Supabase database, deployed to Render, and asked for the confirmation flow, guardrails, and README to stay aligned with the assignment.

AI was used for:

- Scaffolding and implementation of the three required pieces
- Debugging eval failures (search stop-words, outlet numbers, Groq rate limits)
- Deployment diagnosis (Render cannot reach Supabase’s IPv6 direct host)

AI was not used to invent eval scores. The numbers in this README come from `npm run eval`.

Secrets (`LLM_API_KEY`, database password) live only in local `.env` and in the host’s environment. They are not committed.
