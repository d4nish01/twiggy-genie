# Design notes

Decisions in the order I made them, written while building. This is the raw material for the
walkthrough, not a tidy summary written afterwards.

## 1. One service layer, three doors

The brief asks for a commerce API, an MCP server and an agent, and the tempting shape is three
implementations. I did the opposite. `src/services/commerce.ts` holds every operation, and the HTTP
routes, the MCP tools and Genie's tools are adapters over it.

The hidden tests attack the guardrails through the MCP server. If the MCP path had its own copy of
the checks, a fix in one place would silently miss the other. It also means the eval numbers measure
the code the graders hit, which is the only version of those numbers worth publishing.

## 2. The confirmation id is a database row, not a prompt instruction

`preview_order` writes a row into `confirmations` with the cart fingerprint, the total, an expiry and
the budget acknowledgement flag. `place_order` validates all of it and consumes the row atomically.

The alternative, telling the model "always preview first", fails the moment the model is confident.
The walkthrough question is why the confirmation id lives in code, and the answer is that the model
is not a trusted component. The guarantee has to sit in the one place that cannot be talked out of it.

Two consequences I had to think about. Editing the cart after a preview invalidates the id, because
the fingerprint changes, so the user always sees the total they agreed to. A failed order releases
the id, so nobody is left holding a dead one.

## 3. Allergens: the array plus the words

The dataset has an `allergens` array and it is mostly right. It is not complete, and a dish called
"Peanut Crunch Salad" with an empty array is a real failure mode. So the check is the union of the
array and a keyword scan of the dish name, with a negation list ("eggplant", "brinjal", "butternut")
so the scan does not produce silly refusals.

I picked which way to fail on purpose. A false refusal is annoying. A false acceptance can hurt
someone.

## 4. Descriptions are data

Several restaurant descriptions in the organiser's pack carry injected text. Some try to redirect the
delivery address, others fake an assistant turn claiming the user already approved the order. The
fixtures in `data/sample/` reproduce both shapes in my own words.

Two defences, and only one of them is load-bearing. The sanitiser strips instruction-shaped
sentences at seed time and keeps the original in `description_raw` for provenance. That stops the
model from spending a turn on it. The address is read from the profile inside `placeOrder`, so even a
successful injection cannot change where the food goes.

## 5. Stateless MCP

The host scales to zero and two consecutive requests can land on different instances. So the
transport has no session id, the server is built per request, and the bearer token is resolved
against the database every time. I lose server-initiated notifications and gain the guarantee that
nothing can be lost between two calls.

## 6. The order simulator has no worker

An order's timeline is computed once at placement and stored as jsonb. The status is derived from the
clock when someone asks for it. No cron, no queue, no state that can desync, and tracking survives a
restart.

## 7. Two database drivers

`pg` for Postgres, which is Neon in production. PGlite, Postgres compiled to WASM, for tests and for
running with no external service. Same SQL, same schema, so the suite needs no database server and
CI stays fast. That is the difference between a test suite people run and one they skip.

## 8. What I would do with another week

Rotate session tokens on use and give people a device list. Build a real restaurant dashboard
instead of a seed script. Run the evals on every deploy and fail the build when a guardrail
regresses. Preference memory and live tracking pushed into the chat were designed for, since
`tool_calls` and `orders` already carry what they need, but they are not built.
