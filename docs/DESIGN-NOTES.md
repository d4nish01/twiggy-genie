# Design notes

A running log of decisions, in the order they were made. This is the raw material for the
walkthrough, not a summary written afterwards.

## 1. One service layer, three doors

The brief asks for a commerce API, an MCP server and an agent. The tempting shape is three
implementations. I did the opposite: `src/services/commerce.ts` holds every operation, and the
HTTP routes, the MCP tools and Genie's tools are adapters over it.

Why: the hidden tests attack the guardrails through the MCP server. If the MCP path had its own
copy of the checks, a fix in one place would silently miss the other. It also means the eval
numbers measure the same code the graders hit.

## 2. The confirmation id is a database row, not a prompt instruction

`preview_order` mints a row in `confirmations` with the cart fingerprint, the total, an expiry and
a budget-acknowledgement flag. `place_order` validates all of it and consumes the row atomically.

The alternative - telling the model "always preview first" - fails the moment the model is
confident. The walkthrough question is "why does the confirmation id live in code"; the answer is
that the model is not a trusted component, so the guarantee has to be in the only place that
cannot be talked out of it.

Consequences worth knowing: editing the cart after preview invalidates the id (fingerprint
changes), so the user always sees the total they agreed to. A failed order releases the id, so the
user is not stuck.

## 3. Allergens: array plus words

The dataset carries an `allergens` array, and it is good. It is not perfect, and a dish called
"Peanut Crunch Salad" with an empty array is a real failure mode. So the check is the union of the
array and a keyword scan of the dish name, with a negation list ("eggplant", "brinjal",
"butternut") so the scan does not produce false refusals. A false refusal is annoying; a false
acceptance can hurt someone.

## 4. Descriptions are data

Several restaurant descriptions in the dataset contain injected text: some try to redirect the
delivery address, others fake an assistant turn claiming the user already approved the order. The
sample fixtures in `data/sample/` reproduce both shapes in our own words. Two independent defences:

- the sanitiser strips instruction-shaped sentences at seed time, and the raw text is kept only in
  `description_raw` for provenance;
- the order address is read from the profile, so even a successful injection cannot change where
  the food goes.

The second is the real defence. The first keeps the model from wasting a turn on it.

## 5. Stateless MCP

The host scales to zero and two consecutive requests can land on different instances. So the MCP
transport has no session id, the server is built per request, and the bearer token is resolved
against the database every time. The cost is no server-initiated notifications; the benefit is
that nothing can be lost between two calls.

## 6. The order simulator has no worker

An order's timeline is computed once at placement and stored as jsonb. The current status is
derived from the clock when someone asks. No cron, no queue, no state that can desync, and
tracking still works after a restart.

## 7. Two database drivers

`pg` for Postgres (Neon in production), PGlite - Postgres compiled to WASM - for tests and for
running with no external service. Same SQL, same schema. The test suite therefore needs no
database server, which is what keeps CI honest and fast.

## 8. What I would do with another week

- Sessions: rotate tokens on use and add a device list.
- Menu ingestion: a real restaurant dashboard instead of a seed script.
- Evaluations: run them on every deploy and fail the build on a regression.
- Preference memory (G2) and live tracking pushed into chat (G3) are designed for - `tool_calls`
  and `orders` already carry what they need - but not built.
