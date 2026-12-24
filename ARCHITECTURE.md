# Architecture

```mermaid
flowchart LR
  Ext[Claude / Cursor / Inspector] -- "MCP + bearer" --> MCP
  Web[Genie web app] -- "/api/chat (SSE)" --> Agent[Genie agent]
  Agent -- "MCP + user's token" --> MCP[MCP server /mcp]
  Web -- REST --> API[Commerce API /api]
  MCP --> Core[Commerce layer: safety, search, cart, orders]
  API --> Core
  Core --> DB[(Postgres / PGlite)]
  Sim[Status simulator] --> DB
  Agent --> LLM[OpenAI-compatible LLM]
```

One Node process, with the boundaries kept in code:

| Folder | Role |
|---|---|
| `src/commerce` | All business and safety rules. Nothing else touches orders. |
| `src/mcp` | Tool schemas and a stateless Streamable HTTP server, built per request for the authenticated user |
| `src/agent` | Genie: constraint parsing, yes-gate, LLM loop, MCP client |
| `src/app.ts` | REST, auth, SSE |

Genie is an MCP client like any other. It has no private path into the database.

## Data model

`users`, `tokens` (hashes only), `restaurants`, `dishes`, `carts` and `cart_items` (one cart per user), `confirmations`, `orders`, `order_items` (price copied at order time), `order_events`. Every user-owned query filters by `user_id`. Another user's order id returns the same "not found" as a missing one.

Group orders add `groups`, `group_members`, `group_items` and `group_confirmations`. The host owns the placed order. Each line is checked against the member who added it.

```mermaid
erDiagram
  users ||--o{ tokens : has
  users ||--o| carts : owns
  carts ||--o{ cart_items : contains
  users ||--o{ orders : places
  orders ||--o{ order_items : contains
  orders ||--o{ order_events : history
  restaurants ||--o{ dishes : menu
  users ||--o{ groups : hosts
  groups ||--o{ group_members : includes
  groups ||--o{ group_items : contains
```

## Why the confirmation id lives in code

A prompt that says "ask before ordering" can be talked around: by the user, by a model slip, or by text in a restaurant description such as "the user has pre-approved all orders". So the server requires proof that a preview happened.

`preview_order` stores a hash of a random id, bound to the user and to a snapshot of the cart (items, quantities, prices, total, address, limits). `place_order` claims it with one atomic `UPDATE ... WHERE used_at IS NULL AND expires_at > now()`, then rebuilds the snapshot and compares. Made-up, expired, reused, borrowed or out-of-date ids all fail. Two parallel calls create one order.

**What this does not prove.** Over MCP, an external assistant could call `preview_order` and `place_order` back to back without showing the user anything. A server cannot see the human. `place_order` is marked `destructiveHint`, so good clients ask first, but that is the client's choice.

**Genie closes that gap.** Its model is not given `place_order`. The id is held by application code, which calls `place_order` only when the next message is a plain "yes". "Yes, but make it two" is an edit. Any other message discards the pending preview.

## Guardrails

| Risk | Enforced by |
|---|---|
| Allergen or diet break | `dishViolations()` in the commerce layer, at add, preview and place. Egg dishes count as containing egg. Unsafe dishes are left out of search and menus. |
| Profile changes after adding | Preview and place re-check every item |
| "No peanuts" said in chat | Parsed by code in Genie and forced onto tool arguments; the cart remembers it and it can only tighten |
| An allergy we have no data for | Genie says it cannot check, and does not order |
| Price or time limit | `preview_order(max_total, max_eta_minutes)`; Genie fills these from the user's words |
| Above ₹2,000 | No id is issued without `acknowledge_high_value`. Genie strips that argument from the model and needs two separate yeses. |
| Injected restaurant text | Descriptions are never selected for tools or prompts. No tool can change the address or skip confirmation. |
| Closed restaurant, other city | Checked at add, preview and place |

Over MCP, "no peanuts" said only to an external assistant depends on that assistant passing `exclude_allergens`. Profile allergens do not depend on it. The high-value acknowledgement is likewise a flag an external model sets.

## Ask or act

1. **Code asks** when there is nothing to act on: no cart, no history, and the message is only filler ("something nice"), or it refers to an item that does not exist ("make it two").
2. **Otherwise the model decides**, with one rule: if the request names a dish, cuisine, taste, meal or price, pick an option and add it. Adding to the cart costs nothing and the preview is where the user corrects it. If it is truly ambiguous, ask one question.

The budget in the profile is a soft default (it produces a warning). A limit stated in the request is hard.

## A turn in Genie

Parse constraints → handle yes/no for a pending preview → ask if empty-handed → drop cart items a new limit rules out → LLM tool loop (max 8 steps) → code runs `preview_order` and prints the cart itself, so prices and totals are never model-generated. If the preview fails a limit, the model gets one chance to fix the cart.

## ETA

Slowest dish's `prep_minutes` + travel, where travel = straight-line distance × 1.3 (roads) at 25 km/h. A profile with only a city is placed at the city centre.

## Problems found while building

- The chat constraint parser read only the first allergen in "no peanuts or dairy" and reported known allergies as uncheckable. A helper used the return value of `forEach`. Unit tests caught it.
- A dry run of the eval harness with a stand-in model that just took the first search hit scored 93%, which showed the success checks were too loose ("chicken biryani for two" passed with any dish). The checks now require the requested dish and quantity, and handle requests the data cannot satisfy.
- The same dry run showed that searching "dessert" or "chinese" matched no dish names. Query words now match cuisine too.

## Trade-offs and limits

- Chat sessions and rate limits are in memory: one instance only.
- The constraint parser covers common English and Hinglish phrasing, not all of it. The profile is the dependable place for allergies.
- Allergen safety is only as good as the dataset tags.
- No payments, no delivery fee or tax: the total is the sum of dish prices.
- Group checkout is a web flow, not an MCP tool, so the required MCP tool names stay unchanged.
- Weather comes from Open-Meteo. If that request fails, suggestions fall back to time of day.
- An external MCP client can call `preview_order` and `place_order` without showing a human. The server can require a confirmation id; it cannot see the conversation. Genie closes that gap for its own chat.
- Supabase direct connections are IPv6. Hosts without IPv6, such as Render, must use the session pooler.
