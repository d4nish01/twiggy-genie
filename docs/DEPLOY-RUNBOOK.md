# Deploy runbook (Vercel + Neon)

Prepared and verified locally; nothing is created on his accounts without him, and nothing is
pushed until the content check below is approved.

## Values to paste

| Thing | Value |
| --- | --- |
| GitHub repo | `twiggy-genie` |
| Description | `Twiggy Genie - order food from any AI assistant, over MCP. India AI Open Round 2.` |
| Visibility | Public (required by the brief) |
| Neon project / database | `twiggy-genie` / `twiggy`, free plan, Singapore |
| Vercel project | import the GitHub repo, framework preset **Other**, no build command, output directory `public` |
| Vercel region | Mumbai (`bom1`) if offered, otherwise default |

## Environment variables (Vercel → Settings → Environment Variables)

| Key | Value |
| --- | --- |
| `DATABASE_URL` | Neon pooled connection string, with `?sslmode=require` |
| `GEMINI_API_KEY` | from his vault entry "Gemini API key" - filled in the dashboard, never in chat |
| `TOKEN_PEPPER` | `openssl rand -hex 32` |
| `APP_URL` | the deployment URL |
| `NODE_VERSION` | `22` (or set the project's Node version to 22.x) |
| `SIM_TIME_SCALE` | `1` |
| `OVER_BUDGET_THRESHOLD` | `2000` |
| `CONFIRMATION_TTL_SECONDS` | `600` |

## Order of operations

1. **Content check** (already run, re-run before pushing): no `.env`, no tokens, no keys, no full
   dataset, no database dumps. Only `data/sample/` ships.
2. **GitHub** - sign in as d4nish01, create `twiggy-genie`, public, empty. Generate a fine-grained
   token with `Contents: read and write` on that repo, then:
   `git remote add origin https://<token>@github.com/d4nish01/twiggy-genie.git && git push -u origin main`
3. **Neon** - sign in with GitHub, create the project, copy the pooled connection string.
4. **Seed production** from the workspace, once: `DATABASE_URL='<neon-url>' npm run db:setup`
5. **Vercel** - sign in with GitHub, Add New Project, import the repo, set the env vars, deploy.
6. **Verify the live link**: `node scripts/smoke.ts https://<deployment>` - every check must pass.
7. **Evals**: `EVAL_BASE_URL=https://<deployment> node evals/run.ts --concurrency 2`, then paste
   `evals/results/summary.md` into the README where `<!-- EVAL_TABLE -->` is.
8. **Screenshot** the live app (chat, cart panel, tool trace) and the MCP Inspector session.
9. **Walkthrough prep** - docs/walkthrough.md, with the eval failure we actually saw.

## Notes

- Vercel keeps functions warm enough that no keepalive is needed; there is no idle spin-down.
- The MCP endpoint is `/mcp` and is rewritten to `api/mcp.ts`; `tests/vercel.test.ts` covers it.
- `npm run db:setup` is idempotent, so re-running it against Neon is safe.
- Rollback: redeploy an earlier commit; the schema is `if not exists` and the seed only touches the
  catalogue tables.
