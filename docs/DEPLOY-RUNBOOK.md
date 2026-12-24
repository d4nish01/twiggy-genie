# Deploy runbook (Vercel + Neon)

What I used to get the app up, in order, so a redeploy is boring.

## Values

Repo `twiggy-genie`, public. Description: "Twiggy Genie - order food from any AI assistant, over MCP.
India AI Open Round 2."

Neon project `twiggy-genie`, database `twiggy`, free plan, Singapore region.

Vercel project imported from the GitHub repo. Framework preset Other, no build command, output
directory `public`. Region Mumbai (`bom1`) when it is offered, otherwise the default.

## Environment variables

`DATABASE_URL` is the Neon pooled connection string with `?sslmode=require`. `GEMINI_API_KEY` is set
in the Vercel dashboard and nowhere else. `TOKEN_PEPPER` is `openssl rand -hex 32`. `APP_URL` is the
deployment URL. `NODE_VERSION` is 22. The rest have defaults and only need setting to change
behaviour: `SIM_TIME_SCALE=1`, `OVER_BUDGET_THRESHOLD=2000`, `CONFIRMATION_TTL_SECONDS=600`.

## Order of operations

1. Check the tree before pushing anything: no `.env`, no keys, no full dataset, no database dumps.
   Only `data/sample/` ships.
2. Create the repo public and empty, then push `main`.
3. Create the Neon project and copy the pooled connection string.
4. Seed production once from the workspace: `DATABASE_URL='<neon-url>' npm run db:setup`.
5. Import the repo in Vercel, set the variables, deploy.
6. Run `node scripts/smoke.ts https://<deployment>` and require every check to pass.
7. Run `EVAL_BASE_URL=https://<deployment> node evals/run.ts --concurrency 2`, then paste
   `evals/results/summary.md` into the README where `<!-- EVAL_TABLE -->` sits.
8. Screenshot the app (chat, cart panel, tool trace) and the MCP Inspector session.
9. Reread `docs/walkthrough.md` with the eval failure I actually saw.

## Notes

Vercel keeps functions warm enough that no keepalive is needed. The MCP endpoint is `/mcp`, rewritten
to `api/mcp.ts`, and `tests/vercel.test.ts` covers it. `npm run db:setup` is idempotent, so re-running
it against Neon is safe. To roll back, redeploy an earlier commit: the schema is `if not exists` and
the seed only touches the catalogue tables.
