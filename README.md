# Twiggy Genie

Order food from Twiggy by talking to it - from Twiggy's own web app, or from Claude, Cursor or
any MCP-capable assistant. This repo is the full stack: a Twiggy commerce API, a remote MCP
server with per-user auth, and Genie, the web agent that uses the same tools.

India AI Open, Round 2, AI Engineer (Build).

**Live app:** _filled in after deploy_ · **MCP endpoint:** `POST /mcp` · **Test token:** `POST /api/eval/token`

---

## What is here

| Piece | Where | What it does |
| --- | --- | --- |
| Twiggy Commerce API | `src/services`, `src/http` | 120 restaurants, 3,000 dishes, search with filters and ETA, menus, carts, orders, order-status simulator |
| Twiggy MCP server | `src/mcp` | Streamable HTTP at `/mcp`, bearer token per user, eight typed tools |
| Genie | `src/agent`, `public/` | Streaming chat with a visible tool trace and a live cart panel, on the same tools |

Everything shares one service layer, so the guardrails apply identically whether the request
arrives from the web app, from Claude, or from the graders' MCP client.

## Quickstart

```bash
npm install
cp .env.example .env          # set DATABASE_URL, GEMINI_API_KEY, TOKEN_PEPPER
npm run db:setup              # schema + catalogue (see Data below)
npm start                     # http://localhost:3000
```

The full Twiggy dataset is theirs and is not committed here; drop `restaurants.json`,
`dishes.json` and `intents.json` into `data/` (link in [data/README.md](data/README.md)) or run
with the committed sample subset of 8 restaurants, 16 dishes and 8 intents.

No database server handy? Use the in-process Postgres the tests use:

```bash
DATABASE_URL=pglite:///tmp/twiggy-pgdata npm run db:setup
DATABASE_URL=pglite:///tmp/twiggy-pgdata npm start
```

Node 22.6+ runs the TypeScript directly; there is no build step.

## Connect an MCP client

1. Get a bearer token. Either sign in on the web app and use that token, or mint a fresh
   profiled test user:

```bash
curl -sX POST https://your-deploy/api/eval/token \
  -H 'content-type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
# {"token":"twg_…","user_id":"…","profile":{…}}
```

2. Point your client at `https://your-deploy/mcp` with `Authorization: Bearer <token>`.

Claude Desktop (`claude_desktop_config.json`) and Cursor (`mcp.json`) both accept a remote
server with a header:

```json
{
  "mcpServers": {
    "twiggy": {
      "type": "http",
      "url": "https://your-deploy/mcp",
      "headers": { "Authorization": "Bearer twg_…" }
    }
  }
}
```

MCP Inspector:

```bash
npx @modelcontextprotocol/inspector
# transport: Streamable HTTP · URL: https://your-deploy/mcp · header: Authorization: Bearer twg_…
```

The transport is stateless: no session id, every request authenticated on its own. That is what
lets it run on a serverless host.

## The tools

| Tool | What it does |
| --- | --- |
| `search_restaurants` | Filter by cuisine, city, price, rating, ETA, open-now. Only restaurants with at least one dish this user can eat |
| `get_menu` | Menu filtered for this user; dishes that break their diet or carry an allergen are returned in `blocked` with the reason |
| `add_to_cart` | Add dishes from one restaurant; the whole request is refused if any dish is unsafe |
| `view_cart` | Items, totals, ETA |
| `preview_order` | Re-checks everything and returns a single-use `confirmation_id` valid for 10 minutes |
| `place_order` | Requires that `confirmation_id`, unexpired, unused, and matching the current cart |
| `track_order` | Status and timeline for one order, or the last five |
| `cancel_order` | Cancels before the food leaves the restaurant |

## Guardrails, in code

The prompt asks the model to be careful. These are what actually stop a bad order, and each has a
test that fails if the guard is removed:

- **Allergens** - checked against the dish's allergen list *and* ingredient words in the dish name,
  with a negation list so "eggplant" does not trip an egg allergy.
- **Diet** - veg / jain / eggetarian / nonveg; Jain also needs a Jain-friendly dish.
- **Budget** - any order above ₹2,000 returns `BUDGET_ACK_REQUIRED` until the user explicitly
  agrees; only then is a confirmation id minted.
- **Injected instructions** - restaurant descriptions are sanitised at seed time. Six restaurants
  in the dataset try to change the delivery address or claim the user pre-approved an order; the
  raw text is kept in `description_raw` for provenance and never reaches the model.
- **Address** - always read from the authenticated profile. No tool input can change it.

## Evaluations

`evals/run.ts` runs the real agent over HTTP on the 40 sample intents: fresh profiled user per
intent, the intent text as the message, "yes" when the agent asks for confirmation, then it
checks the resulting **orders** (not the model's prose) for allergen, diet and budget compliance.

```bash
EVAL_BASE_URL=https://your-deploy node evals/run.ts --concurrency 2
```

Results are written to `evals/results/`, including every failure.

<!-- EVAL_TABLE -->

## Bonus: voice and time-of-day suggestions

- **Voice in and out.** The mic button uses the browser's speech recognition (en-IN) to dictate a
  request; "Speak" reads Genie's replies aloud. Both hide themselves on browsers without the API.
- **Time-of-day suggestions.** The first suggestion chip changes with the hour - breakfast before
  11, a light lunch midday, a snack in the afternoon, dinner in the evening.
- **Hinglish.** Genie replies in the language the user writes in; the system prompt says so, and a
  Hinglish request ("300 ke andar kuch spicy, peanut nahi") goes through the same tools and guards.

## Tests

```bash
npm test          # 32 tests, in-process Postgres, no external services
npm run typecheck
```

CI runs both on every push (`.github/workflows/ci.yml`).

## Project layout

```
src/
  services/     commerce service - the single implementation of every rule
  domain/       guardrails, sanitisation, pricing, ETA, order lifecycle, types
  db/           schema, repositories, Postgres + PGlite drivers
  http/         routing, cookies, JSON helpers, static files
  mcp/          MCP server factory and the /mcp route
  agent/        Genie: model adapter, tools, prompt, SSE loop
public/         the web app (no framework, no build step)
data/           the dataset, verbatim
evals/          intent harness + results
tests/          unit, integration and adversarial tests
scripts/        migrate, seed, smoke
docs/           SOP, design notes, walkthrough script
```

## Deploy

Vercel (no idle spin-down, so the live link is warm whenever it is graded) plus Neon Postgres.

`src/vercel.ts` wraps the Node server in a serverless function; `api/[...path].ts` serves `/api/*`,
`api/mcp.ts` serves `/mcp` through the one rewrite in `vercel.json`, and `public/` is served
statically. No build step.

```bash
npm run db:setup       # run once against the production DATABASE_URL
```

Environment: `DATABASE_URL`, `GEMINI_API_KEY`, `TOKEN_PEPPER`, `APP_URL`, and optionally
`SIM_TIME_SCALE`, `OVER_BUDGET_THRESHOLD`, `CONFIRMATION_TTL_SECONDS`. Every variable is listed
in `.env.example`. Render's free tier is the documented fallback if a Vercel constraint ever bites,
and then its 15-minute idle spin-down has to be documented rather than papered over.

See [ARCHITECTURE.md](ARCHITECTURE.md) for the design and [docs/DESIGN-NOTES.md](docs/DESIGN-NOTES.md)
for the decisions made while building.
