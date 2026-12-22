import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  connectionEnv,
  createBackup,
  impressionsMigration,
  readBackup,
  recipeReferences,
  repoRoot,
  runPsql,
  tablesWithoutIdentity,
  userTables,
} from "./db-backup.mjs";

function copySnapshot(text) {
  // Send the original JSON in one escaped COPY text field, never as SQL.
  // In particular no input data can produce a standalone COPY terminator.
  return text
    .replaceAll("\\", "\\\\")
    .replaceAll("\t", "\\t")
    .replaceAll("\r", "\\r")
    .replaceAll("\n", "\\n");
}

function replacementSql({ text, columns: snapshotColumns, legacy }) {
  const staging = [];
  const inserts = [];
  const checks = [];
  const restart = [];
  for (const table of userTables) {
    const columns = [...snapshotColumns[table]];
    // jsonb_populate_record supplies nulls for snapshots before 0009.
    if (
      table === "meal_plans" &&
      !columns.includes("average_high_f") &&
      !columns.includes("forecast_at")
    ) {
      columns.push("average_high_f", "forecast_at");
    }
    const columnList = columns.map((name) => `"${name}"`).join(", ");
    const remap = recipeReferences.includes(table);
    checks.push(`
      if (select array_agg(attname::text order by attname::text collate "C")
          from pg_catalog.pg_attribute
          where attrelid = 'public.${table}'::regclass and attnum > 0 and not attisdropped)
         is distinct from array[${[...columns]
           .sort()
           .map((name) => `'${name}'`)
           .join(", ")}]::text[] then
        raise exception 'Limeaid pull: Columns differ for ${table}.';
      end if;`);
    // settings.value is JSONB NOT NULL and may hold a literal JSON null.
    // Read that one member directly; jsonb_populate_record would yield SQL null.
    const stageColumns = columns.map((name) =>
      table === "settings" && name === "value"
        ? "rows.data -> 'value'"
        : `typed."${name}"`,
    );
    staging.push(`
      create temporary table stage_${table} (like public.${table}) on commit drop;
      insert into pg_temp.stage_${table} (${columnList})
      select ${stageColumns.join(", ")}
      from jsonb_array_elements((select data from pg_temp.stage_snapshot) #> '{tables,${table},rows}') as rows(data)
      cross join lateral jsonb_populate_record(null::public.${table}, rows.data) as typed;`);
    inserts.push(`
      insert into public.${table} (${columnList})
      ${tablesWithoutIdentity.has(table) ? "" : "overriding system value"}
      select ${columns.map((name) => (name === "recipe_id" ? "map.local_id" : `stage."${name}"`)).join(", ")}
      from pg_temp.stage_${table} as stage
      ${remap ? "join pg_temp.recipe_map as map on map.source_id = stage.recipe_id" : ""};`);
    if (!tablesWithoutIdentity.has(table)) {
      restart.push(`
        select greatest(max(id), 0) + 1 into next_id from public.${table};
        execute format('alter table public.${table} alter column id restart with %s', next_id);`);
    }
  }

  const publicUserTables = userTables
    .map((table) => `public.${table}`)
    .join(", ");
  return `
    begin;
    set local lock_timeout = '10s';
    set local search_path = pg_catalog;
    do $$ begin
      if inet_server_addr() is not null or inet_client_addr() is not null then
        raise exception 'Limeaid pull: The destination server did not verify a local socket connection.';
      end if;
      if to_regclass('public.pgmigrations') is null then
        raise exception 'Limeaid pull: Local migration history is missing. Apply the matching migrations before retrying.';
      end if;
    end $$;

    create temporary table stage_snapshot (data jsonb not null) on commit drop;
    copy pg_temp.stage_snapshot (data) from stdin;
${copySnapshot(text)}
\\.

    lock table public.pgmigrations in share mode;
    do $$ declare local_history text[]; source_history text[]; begin
      select array_agg(name::text order by run_on, id) into local_history from public.pgmigrations;
      select array_agg(name order by position) into source_history
      from jsonb_array_elements_text((select data from pg_temp.stage_snapshot) -> 'migrations') with ordinality as source(name, position);
      ${legacy ? `source_history := array_append(source_history, '${impressionsMigration}');` : ""}
      -- Seasonality changes only the local catalog, not snapshot data.
      if local_history[array_length(source_history, 1) + 1] = '0008_recipe-seasonality' then
        source_history := array_append(source_history, '0008_recipe-seasonality');
      end if;
      if local_history = array_append(source_history, '0009_plan-forecast') then
        source_history := array_append(source_history, '0009_plan-forecast');
      end if;
      if local_history is distinct from source_history then
        raise exception 'Limeaid pull: Migration history differs (snapshot: %; local: %). Apply the matching migrations before retrying.',
          array_to_string(source_history, ', '), coalesce(array_to_string(local_history, ', '), 'none');
      end if;
    end $$;

    lock table public.recipes in share mode;
    lock table ${publicUserTables} in share row exclusive mode;
    do $$ begin
      ${checks.join("\n")}
    end $$;

    create temporary table stage_recipes (id bigint primary key, slug text not null unique) on commit drop;
    insert into pg_temp.stage_recipes (id, slug)
    select id, slug from jsonb_populate_recordset(null::pg_temp.stage_recipes,
      (select data from pg_temp.stage_snapshot) -> 'recipeMap');
${staging.join("\n")}

    create temporary table recipe_map on commit drop as
    select refs.recipe_id as source_id, source.slug, destination.id as local_id
    from (${recipeReferences.map((table) => `select recipe_id from pg_temp.stage_${table}`).join(" union ")}) as refs
    left join pg_temp.stage_recipes as source on source.id = refs.recipe_id
    left join public.recipes as destination on destination.slug = source.slug;

    do $$ declare missing text; begin
      if exists (select 1 from pg_temp.recipe_map where slug is null) then
        raise exception 'Limeaid pull: The snapshot lacks a referenced recipe.';
      end if;
      select json_agg(slug order by slug)::text into missing from pg_temp.recipe_map where local_id is null;
      if missing is not null then
        raise exception 'Limeaid pull: Missing local recipe slugs: %. Sync the local catalog and retry.', missing;
      end if;
    end $$;

    truncate table ${publicUserTables} restart identity;
    ${inserts.join("\n")}
    do $$ declare next_id bigint; begin
      ${restart.join("\n")}
    end $$;
    commit;
  `;
}

export function pullDatabase(root = repoRoot, snapshotFile) {
  const connection = connectionEnv(path.join(root, "web/.env.local"), {
    local: true,
  });
  const backup =
    snapshotFile === undefined
      ? createBackup(root)
      : readBackup(path.resolve(snapshotFile));
  try {
    runPsql(connection, replacementSql(backup));
  } catch (error) {
    throw new Error(
      `${error.message} Backup retained at ${path.relative(root, backup.file)}.`,
      { cause: error },
    );
  }
  return path.dirname(backup.file);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    const args = process.argv.slice(2);
    if (args.length > 1)
      throw new Error("Usage: npm run db:pull -- [snapshot.json]");
    const directory = pullDatabase(repoRoot, args[0]);
    console.log(
      `Refreshed local user data from ${path.relative(repoRoot, directory)}`,
    );
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
