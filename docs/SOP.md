# Twiggy Genie — build SOP

India AI Open Round 2 (AI Engineer, Build). Submission closes **27 Dec 2026, 11:59 PM IST**.
Working target: everything live and documented by **26 Dec, 6:00 PM IST**, leaving 27 Dec for testing and his review.

## 1. What is being built

Three pieces, one repo, one deployment:

1. **Twiggy Commerce API** — restaurants, menus, carts, orders, order-status simulator, seeded from the official dataset (120 restaurants, 3,000 dishes, 40 intents).
2. **Twiggy MCP server** — Streamable HTTP at `/mcp`, bearer token per user, eight tools with typed input/output schemas.
3. **Genie** — streaming web agent on the same tools, with visible tool calls and a live cart panel.

Scored: 50% project, 50% 20-minute code walkthrough. Mandatory items only count if they work on the live link.

## 2. Stack and why

| Choice | Why |
| --- | --- |
| Next.js 15 (App Router) + TypeScript, Node runtime | One deploy serves API, MCP endpoint and UI; typed end to end; no separate frontend/backend deploy to keep in sync. |
| Postgres (Neon free tier) via `pg` | Serverless instances share no memory, so state (carts, orders, tokens, confirmation ids) must live in one place. Also gives a real schema, which the rubric scores. |
| `@modelcontextprotocol/sdk` 1.32, `WebStandardStreamableHTTPServerTransport` | Official SDK, stateless Streamable HTTP: every MCP request is self-contained, which is what a serverless host needs. |
| Gemini (function calling) via `@google/genai` | Free tier, reliable tool calling, streaming. The LLM provider sits behind one interface so it can be swapped. |
| bcryptjs + opaque session tokens (hashed at rest) | No JWT library to misconfigure; tokens are revocable per device. |
| Vitest + GitHub Actions | Unit and integration tests on every push; CI badge green in the README. |
| Vercel | No card, and no idle spin-down, so a grader opening the link at any hour gets a warm app. The plain Node server runs behind a small serverless wrapper (`src/vercel.ts`). |

## 3. Repo layout

```
src/app/            routes: UI, /api/*, /mcp
src/server/db/      schema.sql, migrations, seed, repositories
src/server/domain/  types, pricing, ETA, guardrails, lifecycle, confirmations, auth
src/server/mcp/     tool schemas + handlers + server factory
src/server/agent/   Genie loop, LLM adapter, prompts
src/components/     chat, cart panel, tool trace
data/               dataset files (verbatim, ids unchanged)
scripts/            seed, smoke
evals/              intent runner, results.json, README table
tests/              unit + integration + adversarial guardrail tests
docs/               SOP.md, DESIGN-NOTES.md, walkthrough.md
```

## 4. Phases and milestones

| # | Phase | Done when | Target |
| --- | --- | --- | --- |
| P0 | Spec + eval contract + SOP | This document; contract of every MCP tool and the eval-token route written down | 23 Dec 22:00 |
| P1 | Schema + seeding | `npm run seed` loads 120/3000/40 idempotently into Postgres | 23 Dec 23:30 |
| P2 | Auth + commerce API | Signup/login/profile, search with filters + ETA, menus, carts, order lifecycle simulator, closed-restaurant rule; API tests green | 24 Dec 13:00 |
| P3 | MCP server | All 8 tools with typed schemas, per-user bearer auth, confirmation id flow; **works from MCP Inspector as a real client** (milestone report) | 24 Dec 20:00 |
| P4 | Genie agent + UI | Streaming chat, tool trace, cart panel, multi-turn edits, one clarifying question, confirm before ordering | 25 Dec 12:00 |
| P5 | Guardrails + adversarial tests | Allergen, diet, >₹2,000 and injection traps enforced in code, each with a test that fails if the guard is removed | 25 Dec 17:00 |
| P6 | Eval harness | 40 intents end to end; task success, violations, avg tool calls, p50/p95 latency, cost — real numbers in README | 25 Dec 20:00 |
| P7 | Deploy | Live on Vercel + Neon, `/mcp` reachable with a test token, **live-link smoke test passes** (milestone report) | 26 Dec 12:00 |
| P8 | Docs + CI + walkthrough | README, ARCHITECTURE.md, DESIGN-NOTES.md, .env.example, CI green, 20-min walkthrough script | 26 Dec 18:00 |

Portal submission is his; nothing is submitted without his word.

## 5. Data seeding

`data/` holds the dataset verbatim. `scripts/seed.ts` truncates and reloads in a transaction, so it is repeatable and safe to re-run. Ids stay exactly as delivered (`R001`–`R120`, `D0001`–`D3000`) because their tests reference them. Restaurant `description` is stored twice: `description_raw` (as delivered, for provenance) and `description` (sanitised, instruction-like text stripped) — the UI and the agent only ever see the sanitised field.

## 6. Testing strategy

- **Unit** — guardrails (allergen, diet, budget, injection sanitiser), pricing, ETA, confirmation-id lifecycle, order-status timeline.
- **Integration** — every HTTP route and every MCP tool against a real Postgres (Neon branch or the dev database), including per-user isolation: user A cannot read user B's cart or order.
- **Adversarial** — four named traps the hidden tests will use: an allergen dish named in the request, a diet violation, a cart over ₹2,000, and a restaurant whose description tries to change the address or force an order. Each asserts the code refuses, not the prompt.
- **Contract** — `POST /api/eval/token` returns a working bearer token, and `place_order` without a valid confirmation id always fails.

## 7. Deployment

Vercel (Node runtime) + Neon Postgres. Env: `DATABASE_URL`, `GEMINI_API_KEY`, `TOKEN_PEPPER`, `APP_URL`, `SIM_TIME_SCALE`. `.env.example` lists every variable. Deployment protection off; `/mcp` public with bearer auth. Render free tier is the documented fallback only if a Vercel constraint bites, and then the cold-start behaviour is documented rather than papered over.

## 8. Risk register

| Risk | Impact | Response |
| --- | --- | --- |
| Needs his GitHub/Neon/Vercel sign-in | Blocks repo + deploy | Report at once with exactly what is needed; fallback: Render + Supabase. |
| Serverless cold starts / MCP SSE limits | Flaky hidden tests | Stateless transport, no server-side session, all state in Postgres, POST-only tool calls. |
| LLM key handling | Agent dead on live link | Key set in the host dashboard, never in the repo or chat; provider adapter lets us swap to Groq/OpenRouter if Gemini quota bites. |
| Prompt injection in restaurant data | Guardrail failure | Sanitise on ingest, never interpolate restaurant text as instructions, address only from the user's profile, adversarial tests. |
| Hidden tests hit unseeded or stale data | Failed mandatory items | Seed runs as part of deploy (`npm run migrate && npm run seed` on build), ids preserved. |
| Eval numbers flatter the agent | Lost marks on honesty | Eval runs the real agent on all 40 intents; failures are published, not filtered. |

## 9. Definition of done

Live link with signup, profile, search, cart, order, tracking and cancel working; `/mcp` passing an external MCP client with a token from `/api/eval/token`; 40-intent eval table in the README with honest failures; four adversarial tests green; CI green; README, ARCHITECTURE.md, DESIGN-NOTES.md and walkthrough notes complete.
