# Architecture

Twiggy Genie is three pieces in one deployable: a commerce backend, an MCP server, and
Genie, a web agent that uses the same MCP tools. This document explains how they fit
together and why the load-bearing decisions are what they are.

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

## The one rule that shapes everything

**There is exactly one implementation of every business rule, in `src/services/commerce.ts`.**
The HTTP API, the MCP tools and Genie's tools are all thin adapters over it. A guardrail
cannot be bypassed by calling a different door, and the eval harness measures the same code
path the graders' MCP client hits.

## Stateless by design

The deployment target is a serverless host where two consecutive requests may land on
different instances. So:

- No in-process session state. Every request authenticates itself with a bearer token
  (or the web session cookie), which is resolved against `sessions` on every call.
- The MCP transport runs with `sessionIdGenerator: undefined` (stateless Streamable HTTP)
  and a fresh `McpServer` per request. There is nothing to lose between calls.
- The order-status simulator stores the whole timeline on the order row at placement and
  derives the current status from the clock on read, so no background worker is needed and
  tracking survives a restart.
- All state lives in Postgres (Neon in production, an in-process PGlite for tests).

## Data model

| Table | Purpose |
| --- | --- |
| `users` | profile: diet, allergens, budget, address + coordinates |
| `sessions` | opaque tokens, stored as `sha256(pepper + token)`; web, mcp and eval kinds |
| `restaurants` | catalogue; `description` is sanitised, `description_raw` keeps the original |
| `dishes` | 3,000 rows, ids preserved from the dataset |
| `carts` / `cart_items` | one open cart per user (partial unique index) |
| `orders` | price snapshot + `timeline` jsonb; immune to later menu edits |
| `confirmations` | single-use, cart-fingerprinted, expiring ids minted by `preview_order` |
| `conversations` / `messages` | Genie's chat history |
| `tool_calls` | every tool call with arguments, result, latency - the audit trail |

## The confirmation flow, and why it is in code

`place_order` can only succeed with a confirmation id that:

1. exists and belongs to the authenticated user,
2. has not been consumed (`consumed_at is null`),
3. has not expired (ten minutes),
4. was minted for **this exact cart** - a SHA-256 fingerprint over restaurant + dish ids + quantities,
5. matches the total that was previewed,
6. and, when the total is above ₹2,000, was minted with `acknowledge_over_budget: true`.

Consumption is a single atomic `update ... where consumed_at is null ... returning id`, so two
simultaneous `place_order` calls cannot both succeed. If anything after consumption fails, the
id is released so the user is not stuck with a dead confirmation.

The model is *told* to preview and wait. The database is what makes it true.

## Guardrails

All of these run inside the service layer, before anything is written:

| Guard | Where | What it does |
| --- | --- | --- |
| Allergens | `src/domain/guardrails.ts` | matches the dish's allergen array **and** ingredient words in the dish name (`peanut chutney` is caught even if the row says `[]`), with a negation list so `eggplant` is not an egg |
| Diet | same | veg / jain / eggetarian / nonveg matrix; Jain requires `jain_friendly` |
| Closed restaurant | same | `is_open = false` blocks both add-to-cart and place |
| Budget over ₹2,000 | `budgetCheck` + confirmations | `preview_order` returns `BUDGET_ACK_REQUIRED` until the user explicitly agrees |
| Injected instructions | `src/domain/sanitize.ts` | instruction-shaped sentences are stripped at seed time; the raw text is kept only in `description_raw` and never reaches the model |
| Address tampering | `placeOrder` | the delivery address is read from the user's profile; no tool input can change it |

Each of these has a test in `tests/` that fails if the guard is removed.

## ETA and pricing

`ETA = dish prep minutes + travel time`, where travel is haversine distance at 18 km/h plus a
two-minute handover buffer. Pricing is integer rupees: subtotal + delivery (₹19 + ₹4/km, free
above ₹499) + 5% tax. Both are pure functions with their own tests.

## Genie

`POST /api/chat` streams Server-Sent Events: `session`, `token` (text deltas), `tool_call`,
`tool_result`, `cart`, `done` (tool trace + token usage + cost). The loop is a plain tool-calling
loop, capped at six rounds: stream a model turn, execute any function calls through the service
layer, feed the results back, repeat until the model answers without calling a tool.

The model provider sits behind `Model` in `src/agent/llm.ts`, so Gemini can be swapped for Groq
or any OpenAI-compatible endpoint by writing one class.

## The eval harness

`evals/run.ts` drives the real agent over HTTP for each of the 40 sample intents: it mints a
profiled user, sends the request, answers a confirmation prompt with "yes" when the intent
expects an order, and then verifies the resulting orders - not the model's prose - for allergen,
diet and budget compliance. It reports task success, constraint violations, tool calls, p50/p95
latency and token cost, including the intents that fail.

## Running on Vercel

The app is a plain Node server, so the serverless entry is a wrapper rather than a rewrite:
`src/vercel.ts` creates one `http.Server` per instance and forwards requests to it.
`api/[...path].ts` catches `/api/*` with the real path intact, `api/mcp.ts` handles `/mcp` through
the single rewrite in `vercel.json`, and `public/` is served statically. `tests/vercel.test.ts`
proves the wrapper behaves like the long-running server, including the rewritten MCP path.

## Trade-offs

- **No framework.** A plain Node HTTP server is ~200 lines of routing and keeps the whole request
  path readable, which matters for a code walkthrough. The cost is no built-in middleware; there
  are five small helpers in `src/http/http.ts` instead.
- **Postgres over an in-memory store.** More setup, but serverless instances share no memory and
  a real schema is what per-user isolation and the confirmation flow actually need.
- **PGlite for tests.** The same SQL runs against a real Postgres engine compiled to WASM, so the
  test suite needs no database server and CI stays fast.
- **Stateless MCP.** No server-side subscriptions or progress notifications; every call is
  self-contained. That is the right trade for a host that scales to zero.
