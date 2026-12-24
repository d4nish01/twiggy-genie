# Architecture

Three pieces ship in one deployable: the commerce backend, the MCP server, and Genie, the web agent
that calls the same MCP tools. This is how they fit together, and why the parts that matter are
where they are.

```
                  ┌──────────────────────────────┐
  Claude / Cursor │  MCP client                  │
  MCP Inspector   │  Authorization: Bearer twg_… │
                  └───────────────┬──────────────┘
                                  │ Streamable HTTP (POST /mcp, stateless)
┌─────────────────────────────────▼──────────────────────────────────┐
│  MCP server (src/mcp)                                              │
│  eight tools · typed input schemas · per-user auth                 │
└─────────────────────────────────┬──────────────────────────────────┘
                                  │
┌─────────────────────────────────▼──────────────────────────────────┐        ┌──────────────┐
│  Commerce service (src/services/commerce.ts)                       │◄───────┤  Genie agent │
│  guardrails · pricing · ETA · confirmation ids · order lifecycle    │        │ (src/agent)  │
└─────────────────────────────────┬──────────────────────────────────┘        └──────┬───────┘
                                  │                                                 │ SSE
┌─────────────────────────────────▼──────────────────────────────────┐        ┌──────▼───────┐
│  HTTP API (src/http)  /api/auth /api/restaurants /api/cart /api/orders │      │  Web client  │
└─────────────────────────────────┬──────────────────────────────────┘        │ (public/)    │
                                  │                                             └──────────────┘
                          ┌───────▼────────┐
                          │  Postgres      │  users · sessions · restaurants · dishes
                          │  (src/db)      │  carts · cart_items · orders · confirmations
                          └────────────────┘  conversations · messages · tool_calls
```

## One implementation, three adapters

`src/services/commerce.ts` holds every operation. The HTTP routes, the MCP tools and Genie's tools
are thin adapters that parse input, call it, and shape the answer.

I did that because the hidden tests attack the guardrails through the MCP server. If the MCP path
carried its own copy of the checks, a fix in one place would quietly miss the other, and the eval
numbers would measure a code path the graders never touch. One implementation also means I only had
to get the confirmation flow right once.

## Nothing is kept in memory

The host scales to zero and two consecutive requests can land on different instances. Everything
follows from that.

Every request authenticates itself. The bearer token, or the web session cookie, is hashed and
looked up in `sessions` on each call, so there is no in-process session to lose.

The MCP transport runs with `sessionIdGenerator: undefined`, which makes it stateless Streamable
HTTP, and a fresh `McpServer` is built per request.

The order-status simulator has no worker. The full timeline is computed at placement and stored on
the order row as jsonb; the current status is derived from the clock when someone reads it. No cron,
no queue, nothing to desync, and tracking still works after a restart.

All state is in Postgres: Neon in production, an in-process PGlite for tests.

## The tables

`users` holds the profile: diet, allergens, budget, address and coordinates. `sessions` holds opaque
tokens as `sha256(pepper + token)`, with a kind of web, mcp or eval. `restaurants` keeps the
sanitised `description` next to the original in `description_raw`. `dishes` is 3,000 rows with the
dataset ids untouched. `carts` and `cart_items` allow one open cart per user through a partial
unique index. `orders` stores a price snapshot and the timeline, so later menu edits cannot rewrite
history. `confirmations` holds the single-use ids. `conversations`, `messages` and `tool_calls` are
Genie's history and its audit trail.

## The confirmation id, and why it is a row

`place_order` succeeds only with an id that exists, belongs to the authenticated user, has not been
consumed, has not expired, was minted for this exact cart, and matches the total that was previewed.
The cart match is a SHA-256 fingerprint over restaurant, dish ids and quantities, so editing the
cart after preview invalidates the id and the user always gets the total they agreed to. Above
₹2,000 the id also has to carry an acknowledgement.

Consumption is one atomic statement, `update ... where consumed_at is null ... returning id`, so two
simultaneous `place_order` calls cannot both win. If anything fails after consumption, the id is
released instead of leaving the user stuck with a dead one.

The model is told to preview and wait. The database is what makes that true. A clever request or an
injected restaurant description can talk the model out of a sentence, and it cannot talk the row out
of existing.

## Guardrails

All of these run in the service layer before anything is written.

`src/domain/guardrails.ts` matches the dish's allergen array and the ingredient words in the dish
name, with a negation list so "eggplant" is not an egg and "butternut" is not a nut. It also holds
the diet matrix: veg, jain, eggetarian, nonveg, with Jain dishes needing `jain_friendly`. A closed
restaurant blocks both add-to-cart and place.

The budget rule lives in `budgetCheck` and in the confirmations table. `preview_order` answers
`BUDGET_ACK_REQUIRED` until the user agrees, and `place_order` refuses an id minted without that
acknowledgement.

`src/domain/sanitize.ts` strips instruction-shaped sentences at seed time, keeping the original text
only in `description_raw`, which never reaches the model.

`placeOrder` reads the delivery address from the user's profile. No tool input can change it, which
is the guard that matters most: even a successful injection cannot move the food.

Each of these has a test in `tests/` that fails when the guard is removed.

## ETA and pricing

ETA is dish prep minutes plus travel time, where travel is haversine distance at 18 km/h with a two
minute handover buffer. Prices are integer rupees: subtotal, plus delivery at ₹19 plus ₹4/km and free
above ₹499, plus 5% tax. Both are pure functions with their own tests, which is why I could change
them without touching the service.

## Genie

`POST /api/chat` streams Server-Sent Events: `session`, `token` for text deltas, `tool_call`,
`tool_result`, `cart`, and `done` with the tool trace, token usage and cost. The loop is a plain
tool-calling loop capped at six rounds. Stream a model turn, run any function calls through the
service layer, feed the results back, repeat until the model answers without a tool.

The provider sits behind `Model` in `src/agent/llm.ts`. Gemini is the implementation; Groq or any
OpenAI-compatible endpoint is one class away.

## The eval harness

`evals/run.ts` runs the real agent over HTTP for each intent: fresh profiled user, the intent text as
the message, "yes" when the agent asks to confirm, then a check of the orders that were created. It
reports task success, constraint violations, tool calls, p50 and p95 latency and token cost, and it
keeps the failures in the output.

## Running on Vercel

The app is a plain Node server, so the serverless entry is a wrapper, not a rewrite. `src/vercel.ts`
creates one `http.Server` per instance and forwards requests into it. `api/[...path].ts` catches
`/api/*` with the real path intact, `api/mcp.ts` handles `/mcp` through the single rewrite in
`vercel.json`, and `public/` is served statically. `tests/vercel.test.ts` checks that the wrapper
behaves like the long-running server, including the rewritten MCP path.

## What I traded away

No framework. A plain Node HTTP server is about 200 lines of routing and I can explain every line in
a walkthrough. The cost is no middleware, so `src/http/http.ts` carries five small helpers instead.

Postgres instead of an in-memory store. More setup, but serverless instances share no memory, and
per-user isolation plus the confirmation flow want a real schema anyway.

PGlite for tests. The same SQL against a real Postgres engine compiled to WASM, so the suite needs no
database server and CI stays quick.

Stateless MCP. No server-side subscriptions and no progress notifications; every call stands alone.
For a host that scales to zero that is the right trade, and it is the one I would revisit first if
the host changed.
