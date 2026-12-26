---
name: calcounter
description: Log food, drinks and caffeine into Connor's CalCounter app, and answer "how many calories / how much protein do I have left today". Use whenever the user says what they ate or drank ("I had…", "just ate…", "log…", "add…", "breakfast was…", "for lunch I…"), names a meal or snack to track, asks about today's calories, macros or caffeine, or wants to fix or delete a logged food. Checks their saved common foods first, otherwise looks the nutrition up on the web, then logs it in one step without asking.
---

# CalCounter food logging

The user wants logging to be instant. They tell you what they ate; you log it and reply in a line or two. Don't ask before logging unless the food is truly ambiguous (for example, an unknown restaurant with wildly different options). Make a sensible assumption, log it, and say what you assumed so they can correct it.

Tool: `/Applications/CalCounter.app/Contents/Resources/calcounter` (below, `cc`). It talks to the CalCounter Mac app and opens it in the background if it isn't running. Every command prints JSON. `cc help` shows the full format.

## Steps

1. **Work out what was eaten**: each food, amount, brand or restaurant, and preparation. Also work out when: it's today unless they say otherwise ("last night" means yesterday, passed as `"date"`).

2. **Check saved foods first.** Run `cc foods <a keyword>` for each food (run these in parallel). Results list the most-logged foods first.
   - A saved meal (`meals[].recipe`) that matches what they said, like "my usual breakfast", is logged as `{"recipe": "<name>"}`.
   - A matching saved food is logged as `{"foodId": "<id>", "quantity": …, "unit": …}`. Use one of its `units`. If they gave no amount, use its `usually` amount.
   - Only use a saved food when it really is the same food. Brand and preparation matter.

3. **Otherwise look it up on the web** (WebSearch, then WebFetch if needed). Use one or two searches per food; stay quick. In order of preference:
   1. The brand's or restaurant's official nutrition page.
   2. The package label, from the brand or a retailer listing.
   3. USDA FoodData Central (fdc.nal.usda.gov) for plain foods: produce, meat, eggs, rice and so on.
   4. Another reputable nutrition database.

   Take calories, protein, carbs and fat for one clearly stated basis, such as per 100 g or per 1 serving. When the serving weight is known, use a gram basis and add the serving as a portion, so both work. Put the page URLs in `sources`. Never make up numbers. If you can only estimate, say "estimated" in your reply.

4. **Pick the amount.** Use a unit the food supports. `piece`, `slice`, `cup`, `tbsp` and so on only work if the food has that portion. For a web food, add the portion yourself when you know its weight (for example, a large egg is `"piece": {"quantity": 50, "unit": "g"}`). With no amount given, use one standard serving and mention it.

5. **Log the whole meal in one call.** Use a heredoc so quoting can't break:
   ```sh
   cc add - <<'JSON'
   {"items": [
     {"foodId": "web-…", "quantity": 2, "unit": "piece"},
     {"food": {"name": "Sourdough bread", "brand": "Dave's Killer Bread",
               "basis": {"quantity": 1, "unit": "serving"},
               "nutrients": {"calories": 130, "protein": 5, "carbs": 24, "fat": 1.5},
               "portions": {"slice": {"quantity": 1, "unit": "serving"}},
               "sources": ["https://…"]},
      "quantity": 1, "unit": "slice"}
   ]}
   JSON
   ```
   Add `"date": "YYYY-MM-DD"` for an earlier day. Separate meals get separate `add` calls. Foods you look up are saved automatically, so next time they come back from `cc foods`.

6. **Reply briefly.** Say what was logged, with kcal and protein, and today's total against the targets (the reply's `day.totals` and `day.remaining`). For example: "Logged 2 eggs + 1 slice sourdough: 270 kcal, 17 g protein. Today: 1,240 kcal, 1,960 left; 92 g protein, 88 left." Mention any assumption in a few words. No tables unless asked.

## Questions and fixes

- "How am I doing today?" or "What's left?": run `cc today` (or `cc day YYYY-MM-DD`) and answer from `totals` and `remaining`.
- "That was 3 eggs, not 2": run `cc today`, find the entry's `entryId`, then `cc update <entryId> 3` (you can add a unit).
- "Delete that" or "I didn't eat that": `cc remove <entryId>`, or `cc remove <mealId>` for the whole meal.

## Caffeine

CalCounter keeps a caffeine log: milligrams and the time of each drink.

- "I had a coffee at 8:10": `cc caffeine 95 Coffee --at 08:10` (24-hour time; leave out `--at` for now). Add `--date YYYY-MM-DD` for an earlier day, which always needs `--at`.
- His usuals, by these exact names so the app's buttons recognise them: `Green Tea` (30 mg per 8 oz), `Performance Gum` (60 mg), `Celsius` (200 mg per 12 oz can; a 16 oz Essentials is a different product, so check its label figure).
- Amount: use what they say. Otherwise use what they logged before for that drink (`cc today`, or `cc day` for recent days), then the brand's published figure from the web, then a typical one: brewed coffee 95 mg per 8 oz, espresso 63 mg per shot, black tea 47 mg per 8 oz. Scale by size, and say which amount you assumed.
- A drink with calories (latte, energy drink, soda) goes in both: `cc add` for the food and `cc caffeine` for the caffeine. Do the same when a logged food or drink clearly has caffeine.
- "How much caffeine today?" or "When was my last coffee?": `cc today` gives `caffeineMg` and the `caffeine` list. Times are UTC; convert to local time.
- Fix one: `cc caffeine --id <caffeineId> 190` or `--id <caffeineId> --at 09:00`. Delete: `cc remove <caffeineId>`.

## If something fails

- If an `ok: false` reply says a unit isn't supported, use one of the units it lists, or add a portion to the web food.
- "CalCounter didn't finish loading": the Mac app couldn't load the site, or the site is an older version without the food bridge. Tell the user. Don't retry in a loop.
- The Mac app and the unlocked iPhone share one log, so what you log here shows up on the phone the next time it syncs.
