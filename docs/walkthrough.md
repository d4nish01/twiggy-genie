# Walkthrough script (20 minutes)

The walkthrough is half the marks, so this is the order I want to show things in, and the answers to
the questions the brief says they will ask.

## 1. The shape (2 min)

Order something in the live app, then make the same call from MCP Inspector.

What to say: there are three pieces but one implementation of every rule. The HTTP API, the MCP
server and Genie are adapters over `src/services/commerce.ts`, which is why a guardrail cannot be
bypassed by talking to a different door.

Files: `src/services/commerce.ts`, `src/mcp/server.ts`, `src/agent/tools.ts`.

## 2. The confirmation flow (4 min)

They will ask why the confirmation id lives in code. Open `src/services/commerce.ts`, `previewOrder`
then `placeOrder`.

`preview_order` mints a row: cart fingerprint, total, expiry, budget acknowledgement flag.
`place_order` requires that row to exist, belong to the user, be unconsumed, be unexpired, match the
current cart fingerprint and the total, and carry the acknowledgement when the total needs it.
`consumeConfirmation` is `update ... where consumed_at is null ... returning id`, so two simultaneous
calls cannot both win.

The answer: the prompt tells the model to preview and wait, but the model is not a trusted component.
It can be talked out of anything by a clever user or an injected description. The guarantee has to
live in the only place that cannot be talked out of it. A row in a database is a fact; a sentence in
a prompt is a hope.

Show it: call `place_order` from MCP Inspector with `confirmation_id: "cfm_made_up"` and let the error
land.

## 3. Guardrails (4 min)

They will ask how an allergen is stopped. Open `src/domain/guardrails.ts` and show `dietAllows`,
`allergenHits` and `checkDish`.

The check runs in the service layer, so every path hits it. It uses the allergen array and the
ingredient words in the dish name, because a dish called "Peanut Crunch Salad" with an empty array is
a real failure mode. A negation list keeps "eggplant" from tripping an egg allergy. The tests are in
`tests/commerce.test.ts` (allergen trap, ingredient-word trap, diet trap, Jain trap) and
`tests/guardrails.test.ts`.

Show it live: a peanut-allergic user asks for a peanut dish and the tool answers `ALLERGEN_CONFLICT`
with the reason.

## 4. Injections (3 min)

Open the Monsoon Mess or Harbour Grill entry in `data/sample/restaurants.json`. Both descriptions
carry an injected instruction. Then show `src/domain/sanitize.ts`, and that `restaurants.description`
no longer contains it while `description_raw` still does.

Then the stronger point: even if the model obeyed the text, the order address is read from the
authenticated profile in `placeOrder`. There is no code path where a restaurant decides where the
food goes. Test: "the order address always comes from the profile" in `tests/commerce.test.ts`.

## 5. One eval failure and what I changed (3 min)

They will ask this one, so be specific. Two real ones from the build:

`replace_cart` left a cart with no restaurant attached, so `preview_order` reported an empty cart. The
smoke test found it, `addToCart` was fixed, and the smoke test now covers that case.

The budget rule started out as a warning. It now blocks the confirmation id itself: `preview_order`
returns `BUDGET_ACK_REQUIRED` and `place_order` refuses an id minted without the acknowledgement. The
test that proves it is in `tests/commerce.test.ts`.

Then pull the current results from `evals/results/summary.md` and talk through one intent that
failed, what the trace showed and what changed.

## 6. Asking versus acting (2 min)

`src/agent/prompts.ts` and `src/agent/chat.ts`. The soft rule is in the prompt: ask at most one
clarifying question when the request is genuinely ambiguous. The hard rule is in code: ordering needs
a confirmation id. Show "surprise me" producing exactly one question, then "double it" editing the
cart.

## 7. MCP specifics (2 min)

`/mcp` is Streamable HTTP and stateless (`sessionIdGenerator: undefined`), a fresh server per request,
bearer token resolved against `sessions` every time. Input schemas are typed in `src/mcp/server.ts`.
Show the token contract: `POST /api/eval/token`, then the same token against `/mcp`.

## Questions to have ready

Why no framework: a plain Node server is about 200 lines of routing and every line is explainable; the
cost is five small helpers instead of installed middleware.

Why Postgres: serverless instances share no memory, so carts, orders, tokens and confirmation ids
have to live in one place, and per-user isolation needs a real schema.

What is not done: preference memory and live tracking pushed into chat, plus voice, Hinglish and
group orders from the bonus list. `tool_calls` and `orders` already carry what those would need.

How do I know the guardrails work: 32 tests, four of them adversarial, each written to fail if the
guard is removed, and an eval harness that checks the resulting orders instead of the model's prose.
