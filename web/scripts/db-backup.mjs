import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parse } from "dotenv";

export const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
export const userTables = [
  "meal_plans",
  "meal_plan_entries",
  "grocery_items",
  "recipe_notes",
  "recipe_ratings",
  "recipe_impressions",
  "settings",
];
export const tablesWithoutIdentity = new Set([
  "settings",
  "recipe_impressions",
]);
export const impressionsMigration = "0007_recipe_impressions";
export const recipeReferences = [
  "meal_plan_entries",
  "recipe_notes",
  "recipe_ratings",
  "recipe_impressions",
];
const knownTables = [
  "recipes",
  "ingredient_departments",
  "ingredient_locations",
  "pgmigrations",
  ...userTables,
];

// Only these file-supplied connection settings, never ambient DATABASE_URL,
// PGHOSTADDR, PGSERVICE, etc., determine where the tools connect.
export function connectionEnv(file, { local = false } = {}) {
  const label = path.basename(file);
  const accepted = local
    ? { host: "PGHOST", port: "PGPORT" }
    : {
        host: "PGHOST",
        port: "PGPORT",
        sslmode: "PGSSLMODE",
        channel_binding: "PGCHANNELBINDING",
      };

  try {
    const url = new URL(parse(fs.readFileSync(file)).DATABASE_URL);
    const database = decodeURIComponent(url.pathname.slice(1));
    if (
      !["postgres:", "postgresql:"].includes(url.protocol) ||
      !database ||
      database.includes("/") ||
      url.hash
    ) {
      throw new Error();
    }

    const config = { PGDATABASE: database };
    for (const [key, value] of url.searchParams) {
      if (!Object.hasOwn(accepted, key) || !value || config[accepted[key]]) {
        throw new Error();
      }
      config[accepted[key]] = value;
    }
    if ((config.PGHOST && url.hostname) || (config.PGPORT && url.port)) {
      throw new Error();
    }
    const host = config.PGHOST ?? decodeURIComponent(url.hostname);
    const port = config.PGPORT ?? (url.port || "5432");
    if (!/^\d{1,5}$/.test(port) || +port < 1 || +port > 65535) {
      throw new Error();
    }

    // Even localhost TCP can be an SSH tunnel to production. The local
    // configuration must use a socket, and pull verifies it on the server too.
    if (local && host && (!path.isAbsolute(host) || host.includes(","))) {
      throw new Error();
    }
    if (!local && !host) throw new Error();

    const connection = {
      ...config,
      PGHOST: host || "/tmp",
      PGPORT: port,
      ...(url.username && { PGUSER: decodeURIComponent(url.username) }),
      ...(url.password && { PGPASSWORD: decodeURIComponent(url.password) }),
      ...(local
        ? { PGSSLMODE: "disable" }
        : { PGOPTIONS: "-c default_transaction_read_only=on" }),
    };
    if (Object.values(connection).some((value) => value.includes("\0"))) {
      throw new Error();
    }
    return connection;
  } catch {
    throw new Error(
      `${label} must specify a valid ${local ? "local PostgreSQL socket" : "PostgreSQL server"} DATABASE_URL.`,
    );
  }
}

export function runPsql(connection, input) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith("PG")),
  );
  const result = spawnSync(
    "psql",
    ["-XqAtw", "-v", "ON_ERROR_STOP=1", "-f", "-"],
    {
      env: {
        ...env,
        LC_ALL: "C",
        PGCLIENTENCODING: "UTF8",
        PGCONNECT_TIMEOUT: "10",
        ...connection,
      },
      encoding: "utf8",
      input,
      maxBuffer: 64 * 1024 * 1024,
    },
  );

  if (result.status !== 0 || result.error) {
    const validation = result.stderr?.match(/ERROR: +Limeaid pull: ([^\n]+)/);
    // Don't print the command environment, raw diagnostics, or input rows.
    throw new Error(
      validation?.[1] ??
        `psql failed (${result.error?.code ?? result.signal ?? result.status}).`,
    );
  }
  return result.stdout;
}

function captureSql(capturedAt) {
  const rowOrder = {
    settings: 'key collate "C"',
    recipe_impressions: "meal_plan_id, recipe_id",
  };
  const tables = userTables.map(
    (table) => `
      '${table}', jsonb_build_object(
        'columns', (select jsonb_agg(attname::text order by attnum) from pg_attribute
          where attrelid = 'public.${table}'::regclass and attnum > 0 and not attisdropped),
        'rows', (select coalesce(jsonb_agg(t order by ${rowOrder[table] ?? "id"}), '[]') from public.${table} t)
      )`,
  );
  return `
    begin isolation level repeatable read read only;
    set local lock_timeout = '10s';
    set local search_path = pg_catalog;
    set local timezone = 'UTC';
    set local row_security = off;
    select jsonb_pretty(jsonb_build_object(
      'formatVersion', 1,
      'capturedAt', '${capturedAt}',
      'migrations', (select jsonb_agg(name order by run_on, id) from public.pgmigrations),
      'unexpectedTables', (select coalesce(jsonb_agg(c.relname order by c.relname), '[]')
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relkind in ('r', 'p', 'f')
          and c.relname not in (${knownTables.map((table) => `'${table}'`).join(", ")})),
      'recipeMap', (select coalesce(jsonb_agg(jsonb_build_object('id', refs.recipe_id, 'slug', r.slug) order by refs.recipe_id), '[]')
        from (${recipeReferences.map((table) => `select recipe_id from public.${table}`).join(" union ")}) refs
        left join public.recipes r on r.id = refs.recipe_id),
      'tables', jsonb_build_object(${tables.join(", ")})
    ));
    commit;
  `;
}

const isObject = (x) =>
  x !== null && typeof x === "object" && !Array.isArray(x);

function validateSnapshot(text) {
  let snapshot;
  try {
    snapshot = JSON.parse(text);
  } catch {
    throw new Error("Invalid snapshot JSON.");
  }
  const { migrations, unexpectedTables, recipeMap, tables } = snapshot ?? {};
  const legacy =
    Array.isArray(migrations) &&
    !migrations.includes(impressionsMigration) &&
    isObject(tables) &&
    !Object.hasOwn(tables, "recipe_impressions");
  if (
    snapshot?.formatVersion !== 1 ||
    !Array.isArray(unexpectedTables) ||
    !isObject(tables) ||
    Object.keys(tables).length !== userTables.length - Number(legacy)
  ) {
    throw new Error("Unrecognized snapshot format or tables.");
  }
  if (unexpectedTables.length) {
    throw new Error(
      `Unclassified production tables: ${JSON.stringify(unexpectedTables)}.`,
    );
  }
  if (
    !Array.isArray(migrations) ||
    !migrations.length ||
    migrations.some(
      (name) => typeof name !== "string" || !/^[\w.-]+$/.test(name),
    ) ||
    new Set(migrations).size !== migrations.length
  ) {
    throw new Error("Invalid migration history in snapshot.");
  }
  if (
    !Array.isArray(recipeMap) ||
    recipeMap.some(
      (row) =>
        !isObject(row) ||
        Object.keys(row).length !== 2 ||
        !Number.isInteger(row.id) ||
        typeof row.slug !== "string",
    )
  ) {
    throw new Error("Invalid recipe ID-to-slug mapping in snapshot.");
  }
  for (const table of userTables) {
    if (legacy && table === "recipe_impressions") continue;
    const { columns, rows } = tables[table] ?? {};
    if (
      !Array.isArray(columns) ||
      !columns.every(
        (name) => typeof name === "string" && /^[a-z_][a-z_0-9]*$/.test(name),
      ) ||
      new Set(columns).size !== columns.length ||
      columns.includes("recipe_id") !== recipeReferences.includes(table) ||
      columns.includes("id") !== !tablesWithoutIdentity.has(table) ||
      (table === "settings" &&
        (!columns.includes("key") || !columns.includes("value"))) ||
      !Array.isArray(rows) ||
      rows.some(
        (row) =>
          !isObject(row) ||
          Object.keys(row).length !== columns.length ||
          !columns.every((name) => Object.hasOwn(row, name)),
      )
    ) {
      throw new Error(`Invalid columns or rows in snapshot table ${table}.`);
    }
  }

  // Parse for validation and metadata only. Keep PostgreSQL's original JSON
  // for storage and import so bigint IDs and arbitrary-precision numbers survive.
  return {
    text,
    legacy,
    columns: Object.fromEntries(
      userTables.map((table) => [
        table,
        tables[table]?.columns ?? [
          "meal_plan_id",
          "recipe_id",
          "first_seen_at",
        ],
      ]),
    ),
  };
}

export function readBackup(file) {
  return { file, ...validateSnapshot(fs.readFileSync(file, "utf8")) };
}

export function createBackup(root = repoRoot) {
  const capturedAt = new Date().toISOString();
  const backups = path.join(root, "backups");
  const directory = path.join(backups, capturedAt.slice(0, 10));
  const file = path.join(directory, "snapshot.json");
  const temporary = path.join(backups, `.pending-${randomUUID()}.json`);
  for (const candidate of [temporary, file]) {
    const ignored = spawnSync(
      "git",
      ["check-ignore", "--quiet", "--", path.relative(root, candidate)],
      { cwd: root },
    );
    if (ignored.status !== 0)
      throw new Error("Refusing to write: backup files must be gitignored.");
  }

  const connection = connectionEnv(path.join(root, "web/.env.production"));
  const snapshot = validateSnapshot(
    runPsql(connection, captureSql(capturedAt)),
  );

  fs.mkdirSync(backups, { recursive: true, mode: 0o700 });
  if (!fs.lstatSync(backups).isDirectory())
    throw new Error("backups/ must be a real directory.");

  const fd = fs.openSync(temporary, "wx", 0o600);
  try {
    try {
      fs.writeFileSync(fd, snapshot.text);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    if (!fs.lstatSync(directory).isDirectory())
      throw new Error("The dated backup path must be a real directory.");
    // Within the same filesystem, a single rename replaces today's snapshot
    // atomically; until it succeeds the previous snapshot is untouched.
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
  return { directory, file, ...snapshot };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    const { directory } = createBackup();
    console.log(
      `Backed up production to ${path.relative(repoRoot, directory)}`,
    );
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
