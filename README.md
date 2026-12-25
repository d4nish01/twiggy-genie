# Twiggy Genie

I built this for India AI Open, Round 2 (AI Engineer, build track). It lets you order food from
Twiggy in three ways: the small web app in `public/`, a remote MCP server that Claude, Cursor or
any MCP client can talk to, and a plain HTTP API underneath both.

All three doors lead to the same service layer, which is the point. The allergy check, the diet
check and the money check cannot be avoided by talking to a different endpoint.

Live app: https://twiggy-genie-v1we.onrender.com. MCP endpoint: `POST /mcp`. Test token: `POST /api/eval/token`.

## Running it locally

```bash
npm install
cp .env.example .env          # DATABASE_URL, GEMINI_API_KEY, TOKEN_PEPPER
npm run db:setup              # schema, then the catalogue
npm start                     # http://localhost:3000
```

Node 22 runs the TypeScript directly, so there is no build step to wait for.

I keep the organiser's dataset out of this repo. Drop `restaurants.json`, `dishes.json` and
`intents.json` into `data/` (the link is in [data/README.md](data/README.md)) and `db:setup` loads
120 restaurants, 3,000 dishes and the 40 intents. Without them it falls back to `data/sample/`,
which is a synthetic set I wrote: 8 restaurants, 16 dishes, 8 intents, same field shapes, same ids,
and it deliberately contains the traps the tests need.

If you do not want to run Postgres, the tests' in-process engine works as a dev database too:

```bash
DATABASE_URL=pglite:///tmp/twiggy-pgdata npm run db:setup
DATABASE_URL=pglite:///tmp/twiggy-pgdata npm start
```

## Connecting an MCP client

You need a bearer token. Sign in on the web app and reuse that session token, or mint a throwaway
user with a profile already set:

```bash
curl -sX POST https://your-deploy/api/eval/token \
  -H 'content-type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
# {"token":"twg_…","user_id":"…","profile":{…}}
```

Point the client at `https://your-deploy/mcp` with `Authorization: Bearer <token>`:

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

That snippet works for Claude Desktop and for Cursor's `mcp.json`. In MCP Inspector, pick
Streamable HTTP, paste the URL, and add the Authorization header.

The transport keeps no session: every request carries its own token and is authenticated on its
own. That is what lets the whole thing run on a host that scales to zero.

## The eight tools

`search_restaurants` filters by cuisine, city, price band, rating, ETA and open-now. It only
returns restaurants that have at least one dish the caller can actually eat.

`get_menu` returns a menu already filtered for that user. Dishes that break their diet or carry an
allergen come back under `blocked` with the reason, so the model can explain the refusal instead of
inventing one.

`add_to_cart` takes dishes from a single restaurant. If any dish in the request is unsafe, the
whole request is refused; there is no partial add that leaves a bad dish in the cart.

`view_cart` returns items, totals and the ETA.

`preview_order` re-runs every check and mints a `confirmation_id` that is good for ten minutes.

`place_order` will not accept anything except that id, unexpired, unused, and matching the cart it
was minted for.

`track_order` gives the status and timeline for one order, or the last five if you pass no id.

`cancel_order` works until the food has left the restaurant.

## What actually stops a bad order

The system prompt asks the model to be careful. Prompts are not enforcement, so every rule below is
a function in `src/domain/` or `src/services/commerce.ts`, and each one has a test that fails if the
guard is deleted.

Allergens are checked against the dish's allergen array and against ingredient words in the dish
name, because "Peanut Crunch Salad" with an empty array is a real failure mode I hit in the data.
A short negation list keeps "eggplant" and "butternut" from tripping an egg or nut allergy. I chose
a false refusal over a false acceptance: the first is annoying, the second can hurt someone.

Diet runs through a veg / jain / eggetarian / nonveg matrix, and Jain dishes also have to be marked
Jain-friendly.

Budget blocks rather than warns. Anything above ₹2,000 returns `BUDGET_ACK_REQUIRED` from
`preview_order`, and only an explicit acknowledgement mints an id that `place_order` will accept.

Injected instructions in restaurant descriptions are stripped when the data is seeded, and the
original text stays in `description_raw` so you can see what arrived. Six restaurants in the
organiser's pack try something: three rewrite the delivery address, three fake an assistant turn
claiming the user already approved an order. The sanitiser stops the model from wasting turns on
them. The real defence is that the delivery address is read from the authenticated profile inside
`placeOrder`, so no text from a restaurant can change where the food goes.

## Evaluations

`evals/run.ts` drives the real agent over HTTP. For each intent it mints a fresh profiled user,
sends the intent text, answers "yes" if the agent asks to confirm, and then checks the orders that
were actually created for allergen, diet and budget compliance. It never grades the model's own
prose, which is the mistake that makes eval numbers meaningless.

```bash
EVAL_BASE_URL=https://your-deploy node evals/run.ts --concurrency 2
```

It writes task success, constraint violations, tool calls, p50/p95 latency and token cost to
`evals/results/`, failures included.

<!-- EVAL_TABLE -->

## A few extras I had time for

The mic button dictates with the browser's speech recognition (en-IN) and "Speak" reads replies
back; both hide themselves on browsers without the API. The first suggestion chip changes with the
hour, so breakfast suggestions stop at 11. And because the prompt asks Genie to answer in the
language it was asked in, a Hinglish request like "300 ke andar kuch spicy, peanut nahi" goes
through the same tools and the same guards.

## Tests

```bash
npm test          # 32 tests, in-process Postgres, nothing external
npm run typecheck
```

CI runs both on every push (`.github/workflows/ci.yml`). Four of the tests are adversarial on
purpose: an allergen dish asked for by name, a diet violation, a cart over ₹2,000, and a restaurant
whose description tries to change the address.

## Where things live

```
src/services/   commerce service, the only place a rule is implemented
src/domain/     guardrails, sanitisation, pricing, ETA, order lifecycle, types
src/db/         schema, repositories, pg and PGlite drivers
src/http/       routing, cookies, JSON helpers, static files
src/mcp/        the MCP server factory and the /mcp route
src/agent/      Genie: model adapter, tools, prompt, SSE loop
public/         the web app, no framework and no build step
data/           dataset (not committed) and the synthetic sample
evals/          intent harness and results
tests/          unit, integration and adversarial tests
scripts/        migrate, seed, smoke
docs/           design notes, walkthrough script, deploy runbook
```

## Deploying

Vercel plus Neon Postgres. I picked Vercel because functions do not idle out, so the link is warm
whenever someone opens it. `src/vercel.ts` wraps the same Node server in a serverless entry;
`api/[...path].ts` serves `/api/*` with the path intact, `api/mcp.ts` serves `/mcp` through the one
rewrite in `vercel.json`, and `public/` is served statically.

Run `npm run db:setup` once against the production `DATABASE_URL`, then set `DATABASE_URL`,
`GEMINI_API_KEY`, `TOKEN_PEPPER` and `APP_URL`. `SIM_TIME_SCALE`, `OVER_BUDGET_THRESHOLD` and
`CONFIRMATION_TTL_SECONDS` have sane defaults and are listed in `.env.example`. Render's free tier
is in `render.yaml` as a fallback, and if it is ever used, its idle spin-down is a real caveat to
write down rather than hide.

[ARCHITECTURE.md](ARCHITECTURE.md) explains how the pieces fit. [docs/DESIGN-NOTES.md](docs/DESIGN-NOTES.md)
is the log of what I tried and what broke. [docs/walkthrough.md](docs/walkthrough.md) is the demo
script.
