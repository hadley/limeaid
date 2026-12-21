import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { runner } from "node-pg-migrate";
import { loadCatalog, repoRoot } from "./recipe-catalog.mjs";
import {
  applyCatalog,
  databaseClient,
  inTransaction,
} from "./update-recipes.mjs";

async function assertEmptyDatabase(client, { lock = false } = {}) {
  const { rows } = await client.query(`
    select tablename from pg_catalog.pg_tables
    where schemaname = 'public' and tablename <> 'pgmigrations' order by tablename`);
  const tables = rows.map(
    ({ tablename }) => `public."${tablename.replaceAll('"', '""')}"`,
  );
  if (lock && tables.length > 0) {
    await client.query(
      `lock table ${tables.join(", ")} in share row exclusive mode`,
    );
  }
  for (const table of tables) {
    const { rowCount } = await client.query(`select 1 from ${table} limit 1`);
    if (rowCount) {
      throw new Error(
        `Seed is only for empty databases; ${table} already contains data. Use recipe sync to update the catalog.`,
      );
    }
  }
}

// Bootstrap historical Mealime ratings only on a new database. They have no
// dates or associated cook, so use the seed timestamp and leave entry_id null.
async function seedRatings(client, root) {
  const file = path.join(root, "db/seed/user-ratings.csv");
  if (!fs.existsSync(file)) return null;
  const ratingMap = { 2: "disliked", 3: "disliked", 4: "liked", 5: "loved" };
  const ratings = fs
    .readFileSync(file, "utf8")
    .split(/\r?\n/)
    .slice(1)
    .flatMap((line) => {
      // Names may contain commas; read the slug and rating from opposite ends.
      const match = line.match(
        /^([^,]*),.*,(\d+),(?:True|False),(?:yes|no),\d+,\d+$/,
      );
      const rating = match && ratingMap[match[2]];
      return rating ? [{ slug: match[1], rating }] : [];
    });
  const { rowCount } = await client.query(
    `
    insert into public.recipe_ratings (recipe_id, rating)
    select r.id, source.rating
    from jsonb_to_recordset($1::jsonb) as source(slug text, rating text)
    join public.recipes r using (slug)
    where r.cookbook_book is null`,
    [JSON.stringify(ratings)],
  );
  return { loaded: rowCount, skipped: ratings.length - rowCount };
}

export async function seedDatabase(client, root = repoRoot) {
  const catalog = loadCatalog(root);
  await assertEmptyDatabase(client);
  // An empty database may not have a schema yet. Refuse to migrate a database
  // with existing data, and recheck under locks before inserting anything.
  await runner({
    dbClient: client,
    dir: path.join(root, "db/migrations"),
    direction: "up",
    schema: "public",
    migrationsTable: "pgmigrations",
    singleTransaction: true,
    verbose: false,
  });
  return inTransaction(client, async () => {
    await assertEmptyDatabase(client, { lock: true });
    const stats = await applyCatalog(client, catalog);
    const ratings = await seedRatings(client, root);
    return { ...stats, ratings };
  });
}

async function main() {
  const client = databaseClient(repoRoot, { url: process.env.DATABASE_URL });
  try {
    await client.connect();
    const { recipes, departments, ratings } = await seedDatabase(client);
    console.log(
      `Loaded ${recipes.inserted} recipes and ${departments.inserted} ingredient classifications`,
    );
    if (ratings) {
      console.log(
        `Loaded ${ratings.loaded} user ratings (${ratings.skipped} skipped, no matching seeded recipe)`,
      );
    }
  } finally {
    await client.end();
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
