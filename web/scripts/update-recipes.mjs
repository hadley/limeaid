import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { parse } from "dotenv";
import pg from "pg";
import { loadCatalog, recipeColumns, repoRoot } from "./recipe-catalog.mjs";

export function databaseClient(root, { production = false, url } = {}) {
  const file = production ? ".env.production" : ".env.local";
  const source = url ? "DATABASE_URL" : `web/${file} DATABASE_URL`;
  try {
    const connection = new URL(
      url ?? parse(fs.readFileSync(path.join(root, "web", file))).DATABASE_URL,
    );
    if (
      !["postgres:", "postgresql:"].includes(connection.protocol) ||
      connection.pathname.length < 2
    ) {
      throw new Error();
    }
    const local = !production && !url;
    if (!connection.hostname && !connection.searchParams.get("host")) {
      if (production) throw new Error();
      connection.searchParams.set("host", "/tmp");
    }
    if (!connection.port && !connection.searchParams.get("port")) {
      connection.searchParams.set("port", "5432");
    }
    const client = new pg.Client({
      connectionString: connection.href,
      ssl: !local && connection.hostname.endsWith(".neon.tech"),
      connectionTimeoutMillis: 10000,
    });
    if (local && !client.host.startsWith("/")) {
      throw new Error();
    }
    return client;
  } catch {
    throw new Error(
      `${source} must specify a valid PostgreSQL ${!production && !url ? "socket URL" : "URL"}.`,
    );
  }
}

export async function inTransaction(client, work, { readOnly = false } = {}) {
  await client.query(
    readOnly ? "begin isolation level repeatable read read only" : "begin",
  );
  try {
    const result = await work();
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback");
    throw error;
  }
}

async function requireMigrations(client, root) {
  const expected = fs
    .readdirSync(path.join(root, "db/migrations"))
    .filter((file) => file.endsWith(".sql"))
    .map((file) => path.basename(file, ".sql"))
    .sort();
  const {
    rows: [{ present }],
  } = await client.query(
    "select to_regclass('public.pgmigrations') is not null as present",
  );
  if (!present)
    throw new Error(
      "Database is not migrated; apply migrations before syncing.",
    );
  const { rows } = await client.query("select name from public.pgmigrations");
  const applied = rows.map(({ name }) => name).sort();
  if (
    expected.length !== applied.length ||
    expected.some((name, i) => applied[i] !== name)
  ) {
    throw new Error(
      "Database migrations do not match this revision; apply the required migrations before syncing.",
    );
  }
}

// Identifiers and SQL types come from constants below, never from catalog data.
async function syncRows(
  client,
  { table, key, columns, rows, dryRun, removeMissing = false },
) {
  const target = `public.${table}`;
  const names = Object.keys(columns);
  const values = names.filter((name) => name !== key);
  const tuple = (alias) =>
    `row(${values.map((name) => `${alias}.${name}`).join(", ")})`;
  const missingFromSource = `not exists (select 1 from incoming where incoming.${key} = t.${key})`;
  const writes = dryRun
    ? ""
    : `,
    updated as (
      update ${target} t set ${values.map((name) => `${name} = d.${name}`).join(", ")}
      from diff d where d.action = 'updated' and d.${key} = t.${key}
    ), inserted as (
      insert into ${target} (${names.join(", ")})
      select ${names.join(", ")} from diff where action = 'inserted'
    )${removeMissing ? `, deleted as (delete from ${target} t where ${missingFromSource})` : ""}`;
  const {
    rows: [counts],
  } = await client.query(
    `
    with incoming as (
      select * from jsonb_to_recordset($1::jsonb)
      as source(${Object.entries(columns)
        .map(([name, type]) => `${name} ${type}`)
        .join(", ")})
    ), diff as (
      select s.*, case
        when t.${key} is null then 'inserted'
        when ${tuple("s")} is distinct from ${tuple("t")} then 'updated'
        else 'unchanged' end as action
      from incoming s left join ${target} t on t.${key} = s.${key}
    )${writes}
    select count(*) filter (where action = 'inserted')::int as inserted,
           count(*) filter (where action = 'updated')::int as updated,
           count(*) filter (where action = 'unchanged')::int as unchanged,
           (select count(*)::int from ${target} t where ${missingFromSource})
             as ${removeMissing ? "deleted" : "retained"}
    from diff`,
    [JSON.stringify(rows)],
  );
  return counts;
}

// Caller holds a transaction and serializes catalog writes. For seed this also
// keeps the optional bootstrap ratings in the same transaction as the catalog.
export async function applyCatalog(client, catalog, { dryRun = false } = {}) {
  const identities = catalog.recipes.map(
    ({ slug, mealime_id, cookbook_book }) => ({
      slug,
      mealime_id,
      cookbook_book,
    }),
  );
  const {
    rows: [conflict],
  } = await client.query(
    `
    with incoming as (
      select * from jsonb_to_recordset($1::jsonb)
      as source(slug text, mealime_id integer, cookbook_book text)
    ), conflicts as (
      select existing.slug as existing, incoming.slug as incoming, incoming.mealime_id,
             existing.cookbook_book as existing_book,
             incoming.cookbook_book as incoming_book,
             existing.mealime_id as existing_mealime_id
      from incoming join public.recipes existing using (slug)
      where row(existing.cookbook_book, existing.mealime_id)
        is distinct from row(incoming.cookbook_book, incoming.mealime_id)
      union all
      select existing.slug, incoming.slug, incoming.mealime_id,
             existing.cookbook_book, incoming.cookbook_book, existing.mealime_id
      from incoming join public.recipes existing using (mealime_id)
      where existing.slug <> incoming.slug
    )
    select * from conflicts order by incoming, existing limit 1`,
    [JSON.stringify(identities)],
  );
  if (conflict) {
    if (conflict.existing !== conflict.incoming) {
      throw new Error(
        `Mealime ID ${conflict.mealime_id} belongs to ${conflict.existing}, not ${conflict.incoming}; handle slug renames explicitly.`,
      );
    }
    const owner = (book, id) =>
      book != null
        ? `cookbook folder ${JSON.stringify(book)}`
        : id != null
          ? `Mealime ID ${id}`
          : "a non-cookbook recipe";
    throw new Error(
      `Slug ${conflict.incoming} belongs to ${owner(conflict.existing_book, conflict.existing_mealime_id)}, not ${owner(conflict.incoming_book, conflict.mealime_id)}; handle ownership changes explicitly.`,
    );
  }
  const recipes = await syncRows(client, {
    table: "recipes",
    key: "slug",
    columns: recipeColumns,
    rows: catalog.recipes,
    dryRun,
  });
  const departments = await syncRows(client, {
    table: "ingredient_departments",
    key: "name",
    columns: { name: "text", department: "text" },
    rows: catalog.classifications,
    dryRun,
    removeMissing: true,
  });
  const locations = await syncRows(client, {
    table: "ingredient_locations",
    key: "name",
    columns: { name: "text", location: "text" },
    rows: catalog.classifications,
    dryRun,
    removeMissing: true,
  });
  return { recipes, departments, locations };
}

export async function syncCatalog(
  client,
  catalog,
  { dryRun = false, root = repoRoot, production = false, fetchImpl } = {},
) {
  if (production && !dryRun) {
    const slugs = catalog.recipes
      .filter(({ cookbook_book }) => cookbook_book != null)
      .map(({ slug }) => slug);
    if (slugs.length) {
      const { verifyCookbookImages } = await import("./cookbook-images.mjs");
      await verifyCookbookImages(slugs, { fetchImage: fetchImpl });
    }
  }
  return inTransaction(
    client,
    async () => {
      await requireMigrations(client, root);
      if (!dryRun) {
        await client.query(`lock table public.ingredient_departments,
        public.ingredient_locations, public.recipes in share row exclusive mode`);
      }
      return applyCatalog(client, catalog, { dryRun });
    },
    { readOnly: dryRun },
  );
}

async function main() {
  const { values } = parseArgs({
    options: {
      "dry-run": { type: "boolean" },
      production: { type: "boolean" },
    },
  });
  const production = values.production ?? false;
  const dryRun = values["dry-run"] ?? false;
  const catalog = loadCatalog();
  const client = databaseClient(repoRoot, { production });
  try {
    await client.connect();
    if (!production) {
      const {
        rows: [{ local }],
      } = await client.query("select inet_server_addr() is null as local");
      if (!local)
        throw new Error(
          "Local recipe sync requires a PostgreSQL socket connection.",
        );
    }
    const stats = await syncCatalog(client, catalog, { dryRun, production });
    const destination = production ? "production" : "local";
    console.log(
      dryRun
        ? `Dry run (${destination}; no changes made):`
        : `Synced ${destination} catalog:`,
    );
    for (const [label, counts] of Object.entries(stats)) {
      console.log(
        `${label}: ${Object.entries(counts)
          .map(([action, n]) => `${n} ${action}`)
          .join(", ")}`,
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
