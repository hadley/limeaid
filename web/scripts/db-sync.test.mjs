import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { createBackup, repoRoot, userTables } from "./db-backup.mjs";
import { pullDatabase } from "./db-pull.mjs";

const tools = ["initdb", "pg_ctl", "psql"];
const unavailable = tools.filter(
  (tool) => spawnSync(tool, ["--version"]).status !== 0,
);
const username = "limeaid_sync_test";
const source = "source_fixture";
const secret = "password-not-for-backups";
const note =
  "Don't lose tabs\t or newlines\n\\.\n\\! this is text, not a psql command\r\n🍋";
const settings = { nesting: ["backslash\\", "\n", null], novelty: 0.7 };
const quote = (text) => `'${text.replaceAll("'", "''")}'`;

describe(
  "database backup and pull",
  {
    skip: unavailable.length
      ? `Missing PostgreSQL tools: ${unavailable.join(", ")}`
      : false,
  },
  () => {
    let temp;
    let cluster;
    let running;
    let serial = 0;

    const env = Object.fromEntries(
      Object.entries(process.env).filter(([name]) => !name.startsWith("PG")),
    );
    function run(command, args, input, extraEnv) {
      return execFileSync(command, args, {
        encoding: "utf8",
        input,
        env: { ...env, ...extraEnv },
        stdio: ["pipe", "pipe", "pipe"],
      });
    }
    function sql(database, input) {
      return run(
        "psql",
        [
          "-XqAt",
          "-v",
          "ON_ERROR_STOP=1",
          "-h",
          temp,
          "-U",
          username,
          "-d",
          database,
          "-f",
          "-",
        ],
        input,
      ).trim();
    }
    function url(database) {
      return `postgres://${username}:${secret}@${encodeURIComponent(temp)}/${database}`;
    }
    function fixture({ ignore = true } = {}) {
      const target = `destination_${++serial}`;
      const root = path.join(temp, target);
      fs.mkdirSync(path.join(root, "web"), { recursive: true });
      run("git", ["init", "-q", root]);
      run("git", ["-C", root, "config", "core.excludesfile", "/dev/null"]);
      if (ignore)
        fs.writeFileSync(path.join(root, ".gitignore"), "/backups/\n");
      fs.writeFileSync(
        path.join(root, "web/.env.production"),
        `DATABASE_URL=${url(source)}\n`,
      );
      fs.writeFileSync(
        path.join(root, "web/.env.local"),
        `DATABASE_URL=${url(target)}\n`,
      );
      sql("postgres", `create database ${target} template fixture_template;`);
      sql(
        target,
        `
      insert into recipes (id, slug, name, ingredients, instructions) overriding system value values
        (10, 'local-only', 'Unshipped recipe', '[]', '[]'),
        (39, 'weekday', 'Locally edited title', '[{"name": "local lime"}]', '[]');
      insert into ingredient_departments values ('lime', 'Local department');
      insert into ingredient_locations values ('lime', 'Local location');
      insert into meal_plans (week_start) values ('2021-01-04');
      insert into meal_plan_entries (meal_plan_id, recipe_id) values (1, 10);
      insert into grocery_items (meal_plan_id, name, display) values (1, 'local item', 'Local item');
      insert into recipe_notes (recipe_id, entry_id, note) values (10, 1, 'local note');
      insert into recipe_ratings (recipe_id, entry_id, rating) values (10, 1, 'liked');
      insert into settings values ('local-only-setting', 'true');
    `,
      );
      return { root, target };
    }
    function userState(database) {
      return sql(
        database,
        userTables
          .map((table) => `select to_jsonb(${table}) from ${table} order by 1;`)
          .join("\n"),
      );
    }
    function backupCount(root) {
      const dir = path.join(root, "backups");
      return fs.existsSync(dir) ? fs.readdirSync(dir).length : 0;
    }

    before(() => {
      temp = fs.mkdtempSync(
        path.join(process.env.PA_SCRATCH_DIR ?? os.tmpdir(), "sync-"),
      );
      cluster = path.join(temp, "cluster");
      run("initdb", [
        "-D",
        cluster,
        "-U",
        username,
        "--auth=trust",
        "--no-locale",
        "--encoding=UTF8",
      ]);
      run("pg_ctl", [
        "-D",
        cluster,
        "-l",
        path.join(temp, "postgres.log"),
        "-o",
        `-F -h '' -k ${JSON.stringify(temp)}`,
        "-w",
        "start",
      ]);
      running = true;
      sql("postgres", "create database fixture_template;");
      sql(
        "fixture_template",
        "create table pgmigrations (id serial primary key, name varchar(255) not null, run_on timestamp not null);",
      );
      const migrations = path.join(repoRoot, "db/migrations");
      for (const file of fs
        .readdirSync(migrations)
        .filter((name) => name.endsWith(".sql"))
        .sort()) {
        const up = fs
          .readFileSync(path.join(migrations, file), "utf8")
          .split("-- Up Migration")[1]
          .split("-- Down Migration")[0];
        sql(
          "fixture_template",
          `${up}\ninsert into pgmigrations (name, run_on) values (${quote(file.slice(0, -4))}, now());`,
        );
      }
      sql("postgres", `create database ${source} template fixture_template;`);
      sql(
        source,
        `
      insert into recipes (id, slug, name, ingredients, instructions) overriding system value values
        (10, 'weekday', 'Production title', '[]', '[]'),
        (33, 'unreferenced', 'Production-only recipe', '[]', '[]');
      insert into ingredient_departments values ('lime', 'Production department');
      insert into ingredient_locations values ('lime', 'Production location');
      insert into meal_plans (id, week_start) overriding system value values (9007199254740993, '2022-01-03');
      insert into meal_plan_entries (id, meal_plan_id, recipe_id, cooked, cooked_at) overriding system value
        values (20, 9007199254740993, 10, true, '2022-01-04 12:00:00.123456+00');
      insert into grocery_items (id, meal_plan_id, name, display, quantity, checked, position) overriding system value
        values (30, 9007199254740993, 'lime', '1 lime', 1.1234567890123456789, true, 5);
      insert into recipe_notes (id, recipe_id, entry_id, note) overriding system value values (40, 10, 20, ${quote(note)});
      insert into recipe_ratings (id, recipe_id, entry_id, rating) overriding system value
        values (50, 10, 20, 'liked'), (51, 10, null, 'loved');
      insert into recipe_impressions (meal_plan_id, recipe_id, first_seen_at)
        values (9007199254740993, 10, '2022-01-03 12:00:00.123456+00');
      insert into settings values
        ('preview', ${quote(JSON.stringify(settings))}),
        ('json-null', 'null'),
        ('precise', '{"numbers": [9007199254740993, 0.01234567890123456789]}');
    `,
      );
    });

    after(() => {
      if (running) run("pg_ctl", ["-D", cluster, "-m", "fast", "-w", "stop"]);
      if (temp) fs.rmSync(temp, { recursive: true, force: true });
    });

    test("publishes only user data, migrations and referenced IDs/slugs in dated JSON", () => {
      const { root } = fixture();
      const backup = createBackup(root);
      assert.equal(backupCount(root), 1);
      assert.deepEqual(fs.readdirSync(backup.directory), ["snapshot.json"]);
      const text = fs.readFileSync(backup.file, "utf8");
      const { capturedAt, migrations, recipeMap, tables } = JSON.parse(text);
      assert.equal(new Date(capturedAt).toISOString(), capturedAt);
      assert.equal(path.basename(backup.directory), capturedAt.slice(0, 10));
      assert.deepEqual(Object.keys(tables).sort(), [...userTables].sort());
      assert.deepEqual(
        migrations,
        sql(source, "select name from pgmigrations order by run_on, id;").split(
          "\n",
        ),
      );
      assert.deepEqual(recipeMap, [{ id: 10, slug: "weekday" }]);
      assert.equal(tables.recipe_notes.rows[0].note, note);
      assert.match(text, /\n +"grocery_items": \{/);
      assert.match(text, /"quantity": 1\.1234567890123456789/);
      assert.match(text, /"id": 9007199254740993/);
      assert.doesNotMatch(
        text,
        /postgres:\/\/|Production title|unreferenced|Production department|Production location/,
      );
      assert.ok(!text.includes(secret));
      assert.equal(fs.statSync(backup.file).mode & 0o777, 0o600);
      assert.equal(fs.statSync(backup.directory).mode & 0o777, 0o700);

      const unignored = fixture({ ignore: false }).root;
      assert.throws(() => createBackup(unignored), /must be gitignored/);
      assert.ok(!fs.existsSync(path.join(unignored, "backups")));
    });

    test("does not publish a capture with missing or unclassified tables", () => {
      const { root, target } = fixture();
      const config = path.join(root, "web/.env.production");
      fs.writeFileSync(config, `DATABASE_URL=${url("nonexistent")}\n`);
      assert.throws(() => createBackup(root), /psql failed/);
      assert.equal(backupCount(root), 0);

      fs.writeFileSync(config, `DATABASE_URL=${url(target)}\n`);
      sql(target, "create table unclassified (id int);");
      assert.throws(
        () => createBackup(root),
        /Unclassified production tables: \["unclassified"\]/,
      );
      assert.equal(backupCount(root), 0);

      sql(target, "drop table unclassified, settings;");
      assert.throws(() => createBackup(root), /psql failed/);
      assert.equal(backupCount(root), 0);
    });

    test("refreshes the same daily file only on success, leaving older backups intact", (t) => {
      const { root, target } = fixture();
      const first = createBackup(root);
      const firstText = fs.readFileSync(first.file, "utf8");
      const older = path.join(root, "backups", "2000-01-01", "snapshot.json");
      const legacy = path.join(
        root,
        "backups",
        "2000-01-01T00-00-00.000Z-previous",
        "database.dump",
      );
      for (const file of [older, legacy]) {
        fs.mkdirSync(path.dirname(file));
        fs.writeFileSync(file, "older backup");
      }

      const config = path.join(root, "web/.env.production");
      fs.writeFileSync(config, `DATABASE_URL=${url(target)}\n`);
      sql(target, "truncate table settings;");
      const second = createBackup(root);
      const secondText = fs.readFileSync(second.file, "utf8");
      assert.equal(second.file, first.file);
      assert.notEqual(secondText, firstText);
      assert.deepEqual(JSON.parse(secondText).tables.settings.rows, []);

      const rename = t.mock.method(fs, "renameSync", () => {
        throw new Error("simulated publication failure");
      });
      assert.throws(() => createBackup(root), /simulated publication failure/);
      rename.mock.restore();
      assert.equal(fs.readFileSync(first.file, "utf8"), secondText);

      sql(target, "drop table settings;");
      assert.throws(() => createBackup(root), /psql failed/);
      assert.equal(fs.readFileSync(first.file, "utf8"), secondText);
      assert.equal(backupCount(root), 3);
      for (const file of [older, legacy])
        assert.equal(fs.readFileSync(file, "utf8"), "older backup");
    });

    test("replaces user data from the saved snapshot, remaps slugs, and advances identities", () => {
      const { root, target } = fixture();
      const sourceBefore = userState(source);
      const before = sql(
        target,
        "select to_jsonb(r) from recipes r order by id; select * from ingredient_departments; select * from ingredient_locations; select * from pgmigrations order by id;",
      );
      const saved = pullDatabase(root);
      assert.ok(fs.existsSync(path.join(saved, "snapshot.json")));
      assert.equal(backupCount(root), 1);
      assert.equal(userState(source), sourceBefore);
      assert.equal(
        userState(target),
        sourceBefore.replaceAll('"recipe_id": 10', '"recipe_id": 39'),
      );
      assert.equal(
        sql(
          target,
          "select to_jsonb(r) from recipes r order by id; select * from ingredient_departments; select * from ingredient_locations; select * from pgmigrations order by id;",
        ),
        before,
      );
      assert.equal(
        sql(
          target,
          "select nextval('meal_plans_id_seq'), nextval('meal_plan_entries_id_seq'), nextval('grocery_items_id_seq'), nextval('recipe_notes_id_seq'), nextval('recipe_ratings_id_seq');",
        ),
        "9007199254740994|21|31|41|52",
      );
    });

    test("restores a pre-impressions snapshot without retaining local impressions", () => {
      const { root, target } = fixture();
      const { file } = createBackup(root);
      const legacy = sql(
        target,
        `select ${quote(fs.readFileSync(file, "utf8"))}::jsonb
        #- '{tables,recipe_impressions}' #- '{migrations,-1}' #- '{migrations,-1}' #- '{migrations,-1}';`,
      );
      const legacyFile = path.join(root, "legacy.json");
      fs.writeFileSync(legacyFile, legacy);
      sql(
        target,
        "insert into recipe_impressions select id, 10, now() from meal_plans;",
      );
      pullDatabase(root, legacyFile);
      assert.equal(
        sql(target, "select count(*) from recipe_impressions;"),
        "0",
      );
      assert.equal(
        sql(target, "select recipe_id from meal_plan_entries;"),
        "39",
      );
    });

    test("restores a saved JSON snapshot with no production configuration", () => {
      const { root, target } = fixture();
      const expected = userState(source).replaceAll(
        '"recipe_id": 10',
        '"recipe_id": 39',
      );
      const { file, directory } = createBackup(root);
      fs.unlinkSync(path.join(root, "web/.env.production"));
      assert.equal(pullDatabase(root, file), directory);
      assert.equal(userState(target), expected);
      assert.equal(backupCount(root), 1);

      const broken = JSON.parse(fs.readFileSync(file, "utf8"));
      delete broken.tables.recipe_notes.rows[0].note;
      const brokenFile = path.join(root, "backups", "broken.json");
      fs.writeFileSync(brokenFile, JSON.stringify(broken));
      assert.throws(
        () => pullDatabase(root, brokenFile),
        /Invalid columns or rows in snapshot table recipe_notes/,
      );
      assert.equal(userState(target), expected);
    });

    test("reports missing slugs and retains both local data and the fresh backup", () => {
      const { root, target } = fixture();
      sql(target, "delete from recipes where slug = 'weekday';");
      const before = userState(target);
      assert.throws(
        () => pullDatabase(root),
        /Missing local recipe slugs: \["weekday"\].*Backup retained/,
      );
      assert.equal(userState(target), before);
      assert.equal(backupCount(root), 1);
    });

    test("checks the entire migration history, not only the latest version", () => {
      const { root, target } = fixture();
      sql(
        target,
        "update pgmigrations set name = '0001_other_baseline' where id = 1;",
      );
      const before = userState(target);
      assert.throws(
        () => pullDatabase(root),
        /Migration history differs.*Backup retained/,
      );
      assert.equal(userState(target), before);
      assert.equal(backupCount(root), 1);
    });

    test("rejects an incompatible table shape before replacing user data", () => {
      const { root, target } = fixture();
      sql(target, "alter table settings add column local_only text;");
      const before = userState(target);
      assert.throws(
        () => pullDatabase(root),
        /Columns differ for settings.*Backup retained/,
      );
      assert.equal(userState(target), before);
      assert.equal(backupCount(root), 1);
    });

    test("rolls back all data and identity resets if an insert fails", () => {
      const { root, target } = fixture();
      sql(
        target,
        "alter table recipe_ratings add check (rating <> 'loved'); select setval('meal_plans_id_seq', 200);",
      );
      const before = userState(target);
      assert.throws(() => pullDatabase(root), /psql failed.*Backup retained/);
      assert.equal(userState(target), before);
      assert.equal(
        sql(target, "select last_value from meal_plans_id_seq;"),
        "200",
      );
      assert.equal(backupCount(root), 1);
    });

    test("refuses TCP, ambient connection overrides, and libpq service routes", () => {
      const { root, target } = fixture();
      const before = userState(target);
      const config = path.join(root, "web/.env.local");
      for (const invalid of [
        `postgres://remote.invalid/${target}`,
        `postgres://localhost/${target}`,
        `postgres:///${target}?host=remote.invalid`,
        `postgres:///${target}?service=external`,
      ]) {
        fs.writeFileSync(config, `DATABASE_URL=${invalid}\n`);
        assert.throws(() => pullDatabase(root), /local PostgreSQL socket/);
        assert.equal(backupCount(root), 0);
        assert.equal(userState(target), before);
      }
      fs.writeFileSync(config, `DATABASE_URL=${url(target)}\n`);
      run(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `import { pullDatabase } from ${JSON.stringify(new URL("./db-pull.mjs", import.meta.url).href)}; pullDatabase(process.argv[1]);`,
          root,
        ],
        undefined,
        {
          DATABASE_URL: "postgres://remote.invalid/wrong",
          PGHOSTADDR: "192.0.2.1",
          PGDATABASE: "wrong",
          PGOPTIONS: "-c default_transaction_read_only=on",
        },
      );
      assert.equal(backupCount(root), 1);
      assert.notEqual(userState(target), before);
    });
  },
);
