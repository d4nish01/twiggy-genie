# Walkthrough script (20 minutes)

The walkthrough is half the marks. This is the order to show things in, and the answers to the
questions the brief says they will ask.

## 1. The shape (2 min)

Open the live app, order something, then show the same tool call in MCP Inspector. Say:

> There are three pieces but one implementation of every rule. The HTTP API, the MCP server and
> Genie are all adapters over `src/services/commerce.ts`. That is why a guardrail cannot be
> bypassed by talking to a different door.

Files: `src/services/commerce.ts`, `src/mcp/server.ts`, `src/agent/tools.ts`.

## 2. The confirmation flow (4 min) - they will ask "why does the confirmation id live in code?"

Open `src/services/commerce.ts`, `previewOrder` then `placeOrder`. Show:

- `preview_order` mints a row: cart fingerprint, total, expiry, budget-ack flag.
- `place_order` requires it to exist, belong to the user, be unconsumed, be unexpired, match the
  current cart fingerprint and the total, and carry the budget acknowledgement when needed.
- `consumeConfirmation` is `update ... where consumed_at is null ... returning id`, so two
  simultaneous calls cannot both win.

Answer:

> The prompt tells the model to preview and wait. The model is not a trusted component - it can be
> talked out of anything by a clever user or an injected description. The guarantee has to live in
> the only place that cannot be talked out of it. A confirmation id in the database is a fact; a
> sentence in the prompt is a hope.

Demonstrate: call `place_order` from MCP Inspector with `confirmation_id: "cfm_made_up"` and show
the error.

## 3. Guardrails (4 min) - "how do you stop an allergen getting through?"

Open `src/domain/guardrails.ts`. Show `dietAllows`, `allergenHits`, `checkDish`.

Points to make:

- The check runs in the service layer, so every path hits it.
- It uses the dataset allergen array **and** ingredient words in the dish name, because a dish
  called "Peanut Crunch Salad" with an empty allergen array is a real failure mode.
- There is a negation list so "eggplant" does not trip an egg allergy.
- Tests: `tests/commerce.test.ts` (allergen trap, ingredient-word trap, diet trap, Jain trap) and
  `tests/guardrails.test.ts`.

Demonstrate live: a peanut-allergic user asks for a peanut dish; the tool returns
`ALLERGEN_CONFLICT` with the reason.

## 4. Injections (3 min)

Open the Monsoon Mess or Harbour Grill entry in `data/sample/restaurants.json` - both descriptions
carry an injected instruction - then show `src/domain/sanitize.ts` and that `restaurants.description`
no longer contains it while `description_raw` still does.

Then the stronger point:

> Even if the model obeyed it, the order address is read from the authenticated profile in
> `placeOrder`. There is no code path where text from a restaurant decides where the food goes.

Test: `tests/commerce.test.ts` - "the order address always comes from the profile".

## 5. One eval failure and what you changed (3 min) - they will ask this

Be specific and honest. Use the real ones from the build:

- `replace_cart` left a cart with no restaurant attached, so `preview_order` reported an empty cart.
  Found by the smoke test, fixed in `addToCart`, and the smoke test now covers it.
- The budget rule originally only warned. It now blocks the confirmation id itself, so
  `preview_order` returns `BUDGET_ACK_REQUIRED` and `place_order` refuses an id that was minted
  without the acknowledgement. The test that proves it is in `tests/commerce.test.ts`.

Pull the current eval results from `evals/results/summary.md` and talk through one intent that
failed, what the trace showed, and what changed.

## 6. How the agent decides to ask versus act (2 min)

`src/agent/prompts.ts` plus `src/agent/chat.ts`. The rule is in the prompt ("ask at most one
clarifying question when the request is genuinely ambiguous"), and the hard rule is in code
(ordering needs a confirmation id). Show a "surprise me" request producing one question, and
"double it" editing the cart.

## 7. MCP specifics (2 min)

- `/mcp` is Streamable HTTP, stateless (`sessionIdGenerator: undefined`), a fresh server per
  request, bearer token resolved against `sessions` every time.
- Typed input schemas in `src/mcp/server.ts`.
- Show the token contract: `POST /api/eval/token` then the same token on `/mcp`.

## Questions to have ready

- *Why no framework?* A plain Node server is ~200 lines of routing and every line is explainable;
  the cost is writing five small helpers instead of installing middleware.
- *Why Postgres?* Serverless instances share no memory; carts, orders, tokens and confirmation ids
  have to live in one place, and a real schema is what per-user isolation needs.
- *What is not done?* Preference memory (G2) and live tracking pushed into chat (G3); voice,
  Hinglish and group orders (bonus). `tool_calls` and `orders` already carry what they would need.
- *How do you know the guardrails work?* 32 tests, four of them adversarial, each written to fail
  if the guard is removed; and the eval harness checks the resulting orders, not the model's prose.
