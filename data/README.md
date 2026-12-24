# Data

The real Twiggy dataset belongs to the India AI Open organisers, so it is not redistributed here.
Download it from the URL in the problem statement:

```
https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832421911-twiggy_genie_v1.zip
```

Unzip `restaurants.json`, `dishes.json` and `intents.json` into this directory, then:

```bash
npm run db:setup                        # 120 restaurants, 3,000 dishes, ids unchanged
EVAL_BASE_URL=... node evals/run.ts     # all 40 intents
```

## What is committed

`data/sample/` is a fixture set I wrote: invented restaurants, dishes and intents with the same field
shapes and the same id style (`R001`, `D0001`). It carries the traps the graders use, an allergen dish,
an allergen that only appears in a dish name, a Jain-only dish, a closed restaurant, a cart that
crosses ₹2,000, and two restaurants whose descriptions contain injected instructions. The tests, CI
and a local demo run on it when the real pack is absent. Nothing in it comes from their files.

Ids are never renumbered when the real pack is loaded. `R001`-`R120` and `D0001`-`D3000` are what
their automated tests expect.
