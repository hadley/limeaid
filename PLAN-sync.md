# Recipe edits, local refreshes, and backups

Git owns the recipe catalog and ingredient classifications. Production owns meal plans, grocery items, ratings, notes, and settings. Local is a preview: refreshing it replaces local user data completely, but never changes recipe source files. SQL migrations own the schema.

## 1. Make recipe edits in git

- Keep db/seed/recipes.jsonl as generated output from the scrape/import pipeline. Commit hand edits to git in db/recipe-edits/<slug>.json, alongside db/seed/ rather than inside it, so re-importing the catalog cannot erase them. An existing recipe's file replaces only the named fields; arrays such as ingredients and instructions are replaced whole. A new recipe needs a complete record.
- Validate the merged catalog before writing: require unique, stable slugs and all required fields. Treat slugs as permanent identifiers; handle renames or removals explicitly rather than inferring them from missing files. A future local editor can write the same JSON files without changing the sync workflow.
- Extend web/scripts/update-recipes.mjs into a transactional catalog sync. Upsert by slug, preserve existing recipe IDs, and sync classifications in the same transaction. Never truncate recipes, delete missing recipes, or write user tables. Provide a dry run that reports inserts, updates, and unchanged rows.
- Expose `npm run sync-recipes` for local preview and `npm run sync-recipes:prod` for an explicit production release from the reviewed revision. Apply any required migrations first. Keep seed for empty databases only, and have it use the same merged catalog.

## 2. Back up production to local files

- Use `npm run db:backup` to capture user data in `backups/YYYY-MM-DD/snapshot.json` (UTC), under the repo's gitignored backups/ directory, which is covered by whole-disk backups. Check the ignore rule before writing and never include environment files or connection strings.
- Export readable JSON with `psql` in one read-only transaction. Include the capture time, ordered migration history, and column names and data for each user table. Omit the Git-owned catalog and ingredient classifications; keep only the ID and slug of each referenced recipe. Reject missing expected data or unclassified public tables rather than silently making an incomplete backup.
- Validate the export before writing it, and publish it with a single atomic rename. A successful same-day capture replaces only that day's file; a failed capture leaves the previous good file intact. Leave older backups, including legacy dumps, alone.

## 3. Refresh local from production

- Add `npm run db:pull` to take a fresh production backup, then use that same snapshot to refresh local. Production is read-only during this operation. Resolve source and destination from their explicit production and local configurations, and refuse to write unless the destination is a verified local database. Treat all local database data as disposable: no overwrite warning or confirmation prompt. Show a subtle, visually distinct “Local preview” badge in the app header only when running locally.
- Stage the snapshot and compare migration histories and columns before touching local data. Resolve production recipe references through stable slugs, not numeric IDs: the local catalog may contain unshipped edits or have different IDs. Abort with the missing slugs if any referenced recipe has no local match; sync the local catalog and retry. An explicit `snapshot.json` path lets `db:pull` restore saved user data locally without contacting production.
- Replace all user tables in one transaction, preserving user-data IDs and relationships, remapping recipe references, and advancing sequences as needed. Leave the local catalog and migrations intact. If validation or import fails, keep local data unchanged and retain the production backup.

## Verification

- Sync twice and confirm the second run makes no changes. Verify that recipe edits and inserts preserve existing meal plans, ratings, and notes.
- Pull into a disposable local database with different recipe IDs and local-only test data. Confirm the test data disappears, production relationships still resolve, and local recipe edits remain intact. Test that missing slugs, incompatible schemas, and a non-local destination are rejected before any replacement.
- Check the JSON includes all user tables but no Git-owned records beyond the referenced IDs and slugs. Verify that successful same-day captures replace the file, failures retain it, and older backups remain intact. Restore a saved file into a disposable database without a production connection, including exact large IDs, numeric values, and escaped text.

## Documentation

- Put the day-to-day workflow in the root README.md: editing recipe JSON, previewing and publishing catalog changes, refreshing local data, and backing up and restoring production data.
- Update AGENTS.md with the ownership rules, recipe edit and backup paths, and the rule that seeding is only for empty databases. Link to README.md for command examples rather than duplicating them.
