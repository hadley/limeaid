# Limeaid (Mealime replacement)

Goal: build a Mealime replacement called Limeaid (Mealime is shutting down).
Dinner-only planning, grocery list feeding HEB curbside via search-URL
handoff, React/Next.js + Postgres on Vercel, single user. The scraped corpus 
below is the seed catalog.

Scraping stage: complete. Full recipe JSON (2-servings US variant) saved to
`recipes-full/<slug>.json` alongside images `recipes-full/<slug>.<jpeg|jpg>`;
both gitignored. Corpus: 2,791 recipes — the COMPLETE app catalog (2,764
recipes incl. all 793 Pro, per `db/seed/mealime-catalog.json`) plus 27 website-only
delisted extras. The website index covers only ~60% of the catalog: it
excludes ALL Pro recipes and other unlisted ones, and the sitemap excludes
Pro too, but Pro recipe PAGES are still live on the website (just orphaned).

Full catalog: `db/seed/mealime-catalog.json` = dump of the authenticated app API
endpoint `POST https://api.mealime.com/api/v2/get_builder_data` (auth:
`authorization: Token token=...`, body `{"source":"my-web","client_id":...}`;
captured from the my.mealime.com "Start a New Meal Plan" flow via Chrome
DevTools protocol on a logged-in session). Per recipe it has: variant id
(2-servings US), recipe_id, name, slug-less identity, is_pro, ruleset
(dinner/simple/breakfast/snack/dessert/cpg), calories, macros, sodium,
price_per_serving, community rating + count, popularity, ingredient_names,
presentation/thumbnail urls, and published_recipe_uuid. That uuid keys the
app's recipe CDN: `https://cdn-recipes.mealime.com/<uuid>.json` serves the
FULL recipe (instructions, line_items, nutrition) with NO auth — this is how
app-only recipes (no website page at all) are scraped. Other working API
endpoint: `POST /api/v2/get_user` (whole account: recipe_ratings keyed by
recipe_id, favourites, history of meal plans with is_cooked flags). There is
NO recipe-catalog REST endpoint.

User data (Hadley's account, extracted 2026-09): `db/seed/user-ratings.csv` (149
ratings, slug/name/rating/is_pro/recipe_id), `db/seed/user-favourites.csv` (4),
`db/seed/user-cooked-history.csv` (times-cooked per recipe, 1 unresolved variant id).
Raw dump with auth token was in /tmp (not committed).

## Site structure

- Index: `https://www.mealime.com/recipes?page=N`, 67 pages, 24 recipes/page.
  There is NO meal-type filter on the index (query params like `?category=dinner`
  are ignored — they return the same results).
- Recipe pages: `https://www.mealime.com/recipes/<slug>/<id>`. The rich data is
  the embedded Next.js blob in `<script id="__NEXT_DATA__" type="application/json">`
  — extract with rvest + jsonlite. Data lives at
  `props.pageProps.publishedRecipe` (id, recipe_id, slug, serving_count,
  cooking_minutes, name, presentation_image_url, cookwares, instructions,
  line_items, nutrition) plus `props.pageProps.schemaMetadata` (category,
  keywords, cuisine, reviewCount). Sanity-check `parsed$page ==
  "/recipes/[slug]/[variantId]"` — Next.js serves a 200 with a 404 page body
  for dead variant ids.
- Key fields: `line_items` = data frame of {quantity, ingredient_name}
  (quantity is "" for pantry staples); `instructions` = data frame of
  {primary_message, secondary_message} where secondary_message holds the
  per-step quantities ("1 tsp red wine vinegar") as newline-separated strings;
  `nutrition` = ~80-field nutrient profile (not yet imported into the schema).
- The page ALSO embeds a schema.org Recipe as JSON-LD, but it is a lossy
  summary: pantry staples have no quantities anywhere in it. Do not use it.
- Variant URLs: the index URL is the 4-servings/US-units variant. The reliable
  way to find other variants is the labeled links on the recipe page itself
  (`a[href*='/recipes/']` with link text "2 servings" / "4 servings" /
  "6 servings" / "US Units" / "Metric Units").
- The `id - 1` = 2-servings US shortcut holds for NEWER recipes only (median id
  ~17k). For ~200 of the oldest recipes (median id ~3.4k) it 404s — variant ids
  there are non-contiguous (e.g. 2/4/6-servings US = id-2/id/id+2, metric a
  distant id). No clean rule (not parity, not a fixed offset); use the page
  links as the fallback.

## Scripts

- `db/seed/scrape-catalog.R`: scrapes catalog recipes missing from the
  corpus (Pro + unlisted — invisible to the index). Pass 1 derives the slug
  from the name (drop stopwords with/a/an/and/of, apostrophe→hyphen,
  stringi transliteration; ~99.9% accurate) and fetches the website page,
  verifying the embedded recipe_id. Pass 2 falls back to the recipe CDN for
  app-only recipes and wraps it in a synthetic `__NEXT_DATA__` (category from
  ruleset, community rating from variant_meta) so import-recipes.R consumes
  it unchanged; caveat: CDN files' altVariants list only the 2-servings US
  variant (no metric/4/6-serving). Resumable; idempotent.
- `db/seed/import-recipes.R`: reads `recipes-full/*.json`, filters to
  `schemaMetadata$category == "Dinner"` (2148 of 2791), writes
  `db/seed/recipes.jsonl` matching the `recipes` table in db/schema.sql.
  Emits structured JSONB shapes: `ingredients` = [{name, quantity, unit,
  display}] (null quantity/unit = pantry staple) and `instructions` = [{text,
  amounts|null}] (amounts = per-step quantity strings). Images referenced as
  `recipes-full/<slug>.<ext>`. Quantity parsing is deterministic (no LLM —
  line_items already splits name/quantity, and all quantity strings match
  `<number> [(pkg size)] [unit words]`); package sizes stay in the unit
  (e.g. `can (15 oz)`) so grocery merging never mixes sizes, and names are
  canonicalized lowercase + comma-inversion only (no singularization).
  Also emits `proteins` = array of all matched protein categories
  (chicken/beef/pork/lamb/turkey/seafood/tofu; [] = vegetarian),
  stored as `text[]` in the schema. Multi-label by design — no
  winner-take-all, so "Prosciutto-Wrapped Cod" = ["pork", "seafood"];
  99 recipes have multiple proteins. Community ratings come from
  `altVariants$average_rating` (0–1 scale, ×5) + `rating_count` — NOT
  `schemaMetadata$reviewScore`, which is missing for most recipes
  (only 1 of 1224 lacks a rating via altVariants). Keyword match on canonical
  ingredient names; patterns match main-dish forms only so seasonings
  (broth, fish sauce, anchovy) don't classify. bacon/prosciutto are
  pork. Known coverage gaps fixed by spot-checking: lamb, prosciutto,
  sole.
- `db/seed/classify-seasonality.R`: after adding recipes, get approval for
  the paid OpenAI batch, then run `Rscript db/seed/classify-seasonality.R`
  from the repo root. Only Mealime and cookbook slugs missing from
  `db/seed/seasonality.csv` are classified. Existing scores are preserved
  even if a recipe changes; no missing slugs means no API call or rewrite.
  Rerun with unchanged inputs to resume from the gitignored batch cache.
  Review and commit the CSV with the recipes before catalog sync. Scores
  range from −1 (cold weather) to +1 (hot weather); missing scores default
  to neutral in seed and sync.
- `db/seed/classify-ingredients.R`: one LLM batch job (OpenAI Batch
  API via ellmer, gpt-6-luna) classifying every canonical ingredient name
  into a grocery department AND a kitchen location; writes
  `db/seed/ingredient-classifications.csv` (name, department, location),
  which seed.mjs loads into `ingredient_departments` +
  `ingredient_locations`. Costs money — check with the user before running.

## Web app (`web/`)

- Suggestions (`web/src/lib/recommend.ts`): one deterministic SQL query per
  page, no stored state. Order = Efraimidis–Spirakis weighted sampling with
  u = md5(week:id), key ln(u)/exp(score/TAU), paged by offset/limit. Score
  blends rating vs novelty (setting `novelty`, default 0.3); cooldown and
  recency are relative to the week start so a week's order never drifts.
  TAU = 1.75 tuned so page 1 is ~10% liked/loved at novelty 0.3. Novelty
  only reorders rated/cooked recipes relative to unrated ones.
- Plan picker is infinite scroll; it's keyed on novelty and the novelty
  server action calls `refresh()`, so changing the slider reorders it live.
- `web/src/lib/settings.ts` = jsonb key/value store (only `novelty` now).

## Database migrations

Schema changes are managed by node-pg-migrate as plain SQL migrations, not by
editing `db/schema.sql`. The schema file is a generated snapshot for reading —
never edit it.

- Migrations live in `db/migrations/NNNN_name.sql`, with `-- Up Migration` and
  `-- Down Migration` sections. Applied migrations are tracked in the
  `pgmigrations` table. All commands run from `web/`:
  - `npm run migrate:create <name>` — scaffold the next numbered migration.
  - `npm run migrate` — apply pending migrations.
  - `npm run migrate:down` — roll back the most recent migration.
  - `npm run db:snapshot` — regenerate `db/schema.sql` after migrating.
- `DATABASE_URL` is read from `web/.env.local` unless already set in the
  environment. Local and production credentials live in separate files:
  - `web/.env.local` — local development (local socket DB only). No password
  locally: `web/src/proxy.ts` skips the auth gate unless `VERCEL` is set, so
  local dev and `next start` are open while the Vercel deployment still
  requires `APP_PASSWORD`.
  - `web/.env.production` — Neon production `DATABASE_URL` only. Both files
    are gitignored (`.env*` in `web/.gitignore`); never commit or paste
    credentials elsewhere.
  Commands:
  - `npm run migrate` — local database (`web/.env.local`).
  - `npm run migrate:prod` — production (`web/.env.production`, no
    `.env.local` loaded). Also `npm run migrate:down` / `migrate:prod:down`.
  Run migrations from a local shell (or CI as a release step) — never during
  `next build` or at request time.
- `npm run seed` is for empty databases only and applies migrations before
  loading data. For existing databases use catalog sync, which preserves
  recipe IDs and user data.
- Git owns the catalog and classifications. Commit recipe overrides in
  `db/recipe-edits/`, alongside generated data in `db/seed/`. Production owns
  meal plans, grocery items, ratings, notes, and settings; pulling production
  replaces local user data but leaves the local catalog intact. Snapshots live
  in gitignored `backups/YYYY-MM-DD/snapshot.json` (UTC), with only user data,
  migration history, and referenced recipe IDs and slugs. A successful same-day
  capture atomically replaces that day's snapshot. See README.md for commands.
- History: `0001_baseline` is the pre-migration schema. Databases that already
  had that schema are baselined by marking the first two migrations applied
  (`npm run migrate -- 2 --fake`), then running `npm run migrate` to apply
  `0003_drop_recipe_image_columns` — which removes the obsolete
  `image_path`/`image_url` columns left behind when images moved to the blob
  store (schema.sql had dropped them, but existing databases were never
  altered). The local dev database is baselined; production was baselined on
  2026-12-12.
- Before a destructive migration against production, test it on a Neon branch
  (copy-on-write clone including data): apply the migration there, verify,
  then apply to the main branch.

## Deployment

- Live on Vercel (Hobby), repo `hadley/limeaid`, root directory `web/`,
  auto-deploys from `main`.
- DB: Vercel Postgres (Neon). Env var injected as `POSTGRES_URL`;
  `web/src/lib/db.ts` falls back from `DATABASE_URL` to `POSTGRES_URL`.
  Apply schema changes with `npm run migrate:prod` (see above); seed
  production from a local shell only for the initial load: `npm run seed`
  with `DATABASE_URL` set from `web/.env.production` (in `web/`).
- Images: 2,791 files uploaded from `recipes-full/` to a public Vercel Blob
  store; base URL hardcoded in `web/src/lib/images.ts` as `BLOB_BASE`
  (`https://waxuaeksz3deu1yk.public.blob.vercel-storage.com`). Upload via
  `BLOB_READ_WRITE_TOKEN=... node scripts/upload-images.mjs` — resumable
  (skips existing blobs), retries on 429. Local `web/public/recipes/` is a
  stale copy for dev only.

## Publishing cookbook recipes

From `web/`, preview with `node scripts/import-cookbooks.mjs --dry-run`.
Review the adaptations and artwork, and get approval for new ingredient
classifications before importing. Run `node scripts/cookbook-images.mjs preview`
to prepare local WebPs. Review the full local sync dry run (especially any
classification deletions), sync locally, and check recipe pages and grocery
merging. Commit the snapshots and classification CSV together after approval;
do not commit the private source material or local WebPs.

Get approval before changing production. Apply required migrations before
pushing code that depends on them. From `web/`:

```sh
env -u DATABASE_URL npm run migrate:prod
env -u BLOB_READ_WRITE_TOKEN node --env-file=.env.production scripts/cookbook-images.mjs publish
node scripts/cookbook-images.mjs verify
npm run sync-recipes:prod -- --dry-run
```

Keep `BLOB_READ_WRITE_TOKEN` in the gitignored `web/.env.production` file.
If an upload is unconfirmed, wait briefly and rerun `publish`; it skips
already public artwork. If one delayed confirmation blocks the batch, run
`publish --slug <slug>` for each remaining image, then verify the entire batch.
Publishing needs the prepared WebPs; verification and sync do not need the
private checkout. Do not sync until all artwork verifies and the dry run has
no unexpected updates or classification deletions. Then run
`npm run sync-recipes:prod` and repeat the dry run to confirm zero changes.
Check a published recipe and grocery merging in the deployed app. Do not reseed.

## Conventions

- Format changed files with Prettier in `web/` and Air for R. Positron
  formats on save. For edits outside the editor, run `npx prettier --write
  <files>` from `web/` or `air format <files>` for R.

- Keep plans in the gitignored `plans/` directory. Always update each plan as
  work progresses: mark completed steps, record decisions and blockers, and
  leave a concrete next step so work can resume without the chat history.

- Use `pak::pak()` to install packages; base R pipe `|>`.
- Always check with the user before running any LLM batch jobs — they cost
  money.
- jsonlite gotchas when emitting the JSONL: NULL list elements serialize as
  `{}` — use `NA` with `na = "null"` instead; wrap single-element vectors in
  `I()` so `auto_unbox = TRUE` doesn't collapse them to bare strings.
