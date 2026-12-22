import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import pg from "pg";
import {
  loadCatalog,
  loadClassifications,
  loadRecipes,
  repoRoot,
} from "./recipe-catalog.mjs";
import { seedDatabase } from "./seed.mjs";
import { databaseClient, syncCatalog } from "./update-recipes.mjs";

const tempDir = () =>
  fs.mkdtempSync(
    path.join(process.env.PA_SCRATCH_DIR ?? os.tmpdir(), "catalog-"),
  );
const clean = (dir) => fs.rmSync(dir, { recursive: true, force: true });
const recipe = (slug, fields = {}) => ({
  slug,
  name: slug,
  proteins: ["chicken"],
  community_rating: 4.27,
  ingredients: [{ name: "lime", quantity: 1, unit: null, display: "1 lime" }],
  instructions: [{ text: "Cut the lime.", amounts: ["1 lime"] }],
  ...fields,
});
const cookbookRecipe = (slug, fields = {}) => ({
  slug,
  name: slug,
  source: "Weeknight Dinners, p. 13",
  servings: 3,
  proteins: [],
  total_time_minutes: 25,
  ingredients: [{ name: "lime", quantity: 1, unit: null, display: "1 lime" }],
  instructions: [{ text: "Cut the lime.", amounts: ["1 lime"] }],
  ...fields,
});
function snapshot(root, book, slug, data = cookbookRecipe(slug)) {
  const directory = path.join(root, "db/cookbook-recipes", book);
  fs.mkdirSync(directory, { recursive: true });
  const file = path.join(directory, `${slug}.json`);
  fs.writeFileSync(file, JSON.stringify(data));
  return file;
}

const updateBase = (root, recipes) =>
  fs.writeFileSync(
    path.join(root, "db/seed/recipes.jsonl"),
    recipes.map((r) => JSON.stringify(r)).join("\n"),
  );
const updateClasses = (root, rows) =>
  fs.writeFileSync(
    path.join(root, "db/seed/ingredient-classifications.csv"),
    `"name","department","location"\r\n${rows.join("\r\n")}\r\n`,
  );
const edit = (root, slug, data) =>
  fs.writeFileSync(
    path.join(root, "db/recipe-edits", `${slug}.json`),
    JSON.stringify(data),
  );

function fixture(root) {
  fs.mkdirSync(path.join(root, "db/seed"), { recursive: true });
  fs.mkdirSync(path.join(root, "db/recipe-edits"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "db/seed/seasonality.csv"),
    '"slug","score"\n',
  );
  updateBase(root, [recipe("weeknight", { mealime_id: 42 }), recipe("older")]);
  updateClasses(root, [
    '"lime","Produce","Fridge"',
    '"old item","Produce","Fridge"',
  ]);
}

test("seasonality joins by slug, defaults to neutral and rejects bad scores", (t) => {
  const root = tempDir();
  t.after(() => clean(root));
  fixture(root);
  const file = path.join(root, "db/seed/seasonality.csv");
  fs.appendFileSync(file, '"older",-0.4\n');
  assert.deepEqual(
    loadCatalog(root).recipes.map((r) => r.seasonality),
    [0, -0.4],
  );
  fs.appendFileSync(file, '"weeknight",1.1\n');
  assert.throws(() => loadCatalog(root), /seasonality score/);
});

test("repository catalog validates without a database", () => {
  const { recipes, classifications } = loadCatalog();
  assert.ok(recipes.length > 0);
  assert.ok(classifications.length > 0);
});

test("recipe edits merge by slug, replace arrays, and support complete new recipes", (t) => {
  const root = tempDir();
  t.after(() => clean(root));
  fixture(root);
  const ingredients = [
    { name: "salt", quantity: null, unit: null, display: "salt" },
  ];
  edit(root, "weeknight", {
    name: "Hand edited",
    ingredients,
    instructions: [],
    community_rating: null,
  });
  edit(root, "new-recipe", {
    slug: "new-recipe",
    name: "New recipe",
    ingredients,
    instructions: [],
  });
  const recipes = loadRecipes(root);
  assert.deepEqual(
    recipes.map((r) => r.slug),
    ["weeknight", "older", "new-recipe"],
  );
  assert.deepEqual(recipes[0], {
    ...recipe("weeknight", {
      name: "Hand edited",
      mealime_id: 42,
      ingredients,
      instructions: [],
      community_rating: null,
    }),
    source_url: null,
    category: null,
    total_time_minutes: null,
    yield: null,
    community_rating_count: null,
    cookbook_book: null,
    cookbook_source: null,
    servings: null,
    seasonality: null,
  });
  assert.deepEqual(recipes[2].proteins, []);
  assert.equal(recipes[2].mealime_id, null);
});

test("the merged catalog reads standalone author snapshots without changing legacy recipes", (t) => {
  const root = tempDir();
  t.after(() => clean(root));
  fixture(root);
  const authored = cookbookRecipe("new-dinner");
  snapshot(root, "weeknight-dinners", "new-dinner", authored);
  snapshot(
    root,
    "weeknight-dinners",
    "optional-source",
    cookbookRecipe("optional-source", { source: " " }),
  );
  assert.deepEqual(
    loadRecipes(root).map(({ slug }) => slug),
    ["weeknight", "older"],
  );
  const { recipes } = loadCatalog(root);
  const { source, ...fields } = authored;
  assert.deepEqual(
    recipes.find(({ slug }) => slug === authored.slug),
    {
      ...fields,
      cookbook_book: "weeknight-dinners",
      seasonality: 0,
      cookbook_source: source,
      category: null,
      source_url: null,
      yield: null,
      mealime_id: null,
      community_rating: null,
      community_rating_count: null,
    },
  );
  assert.equal(
    recipes.find(({ slug }) => slug === "optional-source").cookbook_source,
    null,
  );
});

test("cookbook snapshots cannot override other owners or supply DB-owned fields", (t) => {
  const root = tempDir();
  t.after(() => clean(root));
  fixture(root);
  const seeded = snapshot(root, "book-a", "weeknight");
  assert.throws(
    () => loadCatalog(root),
    /book-a\/weeknight\.json: slug weeknight is already owned/,
  );
  fs.unlinkSync(seeded);
  edit(root, "edited", recipe("edited"));
  const edited = snapshot(root, "book-a", "edited");
  assert.throws(
    () => loadCatalog(root),
    /book-a\/edited\.json: slug edited is already owned/,
  );
  fs.unlinkSync(edited);
  const duplicate = snapshot(root, "book-a", "new-dinner");
  snapshot(root, "book-b", "new-dinner");
  assert.throws(
    () => loadCatalog(root),
    /book-b\/new-dinner\.json: slug new-dinner is already owned by db\/cookbook-recipes\/book-a\/new-dinner\.json/,
  );
  fs.unlinkSync(duplicate);
  snapshot(
    root,
    "book-b",
    "new-dinner",
    cookbookRecipe("new-dinner", { cookbook_book: "fake" }),
  );
  assert.throws(
    () => loadCatalog(root),
    /unknown recipe field "cookbook_book"/,
  );
});

test("rejects malformed or unclassified cookbook snapshots before seed or sync", (t) => {
  const root = tempDir();
  t.after(() => clean(root));
  fixture(root);
  for (const [fields, error] of [
    [{ slug: "different" }, /slug must be lowercase and match the filename/],
    [{ servings: undefined }, /servings must be a positive 32-bit integer/],
    [{ servings: 0 }, /servings must be a positive 32-bit integer/],
    [{ servings: 2147483648 }, /servings must be a positive 32-bit integer/],
    [
      { proteins: ["cheese"] },
      /proteins must be an array of distinct protein names/,
    ],
    [
      {
        ingredients: [
          { name: "lime", quantity: null, unit: "cup", display: "lime" },
        ],
      },
      /unit must be null when quantity is null/,
    ],
    [
      {
        ingredients: [
          { name: "unknown", quantity: 1, unit: null, display: "unknown" },
        ],
      },
      /missing ingredient classifications: unknown/,
    ],
    [{ instructions: [{ text: "Cook." }] }, /instructions\[0\]\.amounts/],
  ]) {
    snapshot(
      root,
      "book-a",
      "new-dinner",
      cookbookRecipe("new-dinner", fields),
    );
    assert.throws(() => loadCatalog(root), error);
  }
});

test("rejects invalid recipes, conflicting IDs, renames, and duplicate slugs", (t) => {
  const root = tempDir();
  t.after(() => clean(root));
  fixture(root);
  for (const [patch, error] of [
    [{ slug: "renamed" }, /slug must match the filename/],
    [{ typo: "value" }, /unknown recipe field "typo"/],
    [{ name: null }, /name must be nonblank/],
    [{ ingredients: {} }, /ingredients must be an array/],
    [{ ingredients: [{ name: "lime" }] }, /ingredients\[0\]\.quantity/],
    [
      { instructions: [{ text: "Cook", amounts: "one" }] },
      /instructions\[0\]\.amounts/,
    ],
  ]) {
    edit(root, "weeknight", patch);
    assert.throws(() => loadRecipes(root), error);
  }
  edit(root, "weeknight", {});
  edit(root, "new-recipe", { slug: "new-recipe", name: "Incomplete" });
  assert.throws(
    () => loadRecipes(root),
    /new-recipe\.json: ingredients must be an array/,
  );
  edit(root, "new-recipe", recipe("new-recipe", { mealime_id: 42 }));
  assert.throws(
    () => loadRecipes(root),
    /Mealime ID 42 is already assigned to weeknight/,
  );
  updateBase(root, [recipe("weeknight"), recipe("weeknight")]);
  assert.throws(() => loadRecipes(root), /duplicate slug weeknight/);
  updateBase(root, [recipe("Weeknight")]);
  assert.throws(() => loadRecipes(root), /invalid slug/);
});

test("classification CSV handles quotes and commas, and rejects invalid rows", (t) => {
  const root = tempDir();
  t.after(() => clean(root));
  fixture(root);
  updateClasses(root, ['"lime, ""small""",Produce,"Fridge"']);
  assert.deepEqual(loadClassifications(root), [
    { name: 'lime, "small"', department: "Produce", location: "Fridge" },
  ]);
  for (const [rows, error] of [
    [
      ["lime,Produce,Fridge", "lime,Frozen,Freezer"],
      /duplicate classification for lime/,
    ],
    [["lime,Produce"], /expected three CSV fields/],
    [["lime,Produce,"], /must be nonblank/],
  ]) {
    updateClasses(root, rows);
    assert.throws(() => loadClassifications(root), error);
  }
});

test("local database configuration refuses a TCP destination", (t) => {
  const root = tempDir();
  t.after(() => clean(root));
  fs.mkdirSync(path.join(root, "web"));
  const env = path.join(root, "web/.env.local");
  fs.writeFileSync(env, "DATABASE_URL=postgresql://localhost/fixture\n");
  assert.throws(() => databaseClient(root), /requires|socket URL/);
  fs.writeFileSync(env, "DATABASE_URL=postgresql:///fixture\n");
  assert.equal(databaseClient(root).host, "/tmp");
});

const tools = ["initdb", "pg_ctl"];
const missing = tools.filter(
  (tool) => spawnSync(tool, ["--version"]).status !== 0,
);
describe(
  "catalog sync in disposable PostgreSQL",
  {
    skip: missing.length
      ? `Missing PostgreSQL tools: ${missing.join(", ")}`
      : process.getuid?.() === 0
        ? "initdb cannot run as root"
        : false,
  },
  () => {
    let temp;
    let cluster;
    let started = false;
    let databaseCount = 0;
    const username = "catalog_test";
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([name]) => !name.startsWith("PG")),
    );
    function run(command, args) {
      return execFileSync(command, args, { env, stdio: "pipe" });
    }
    const connect = async (database) => {
      const client = new pg.Client({
        host: temp,
        port: 5432,
        user: username,
        database,
        ssl: false,
      });
      await client.connect();
      return client;
    };

    before(() => {
      temp = tempDir();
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
        `-F -h '' -k '${temp}'`,
        "-w",
        "start",
      ]);
      started = true;
    });
    after(() => {
      if (started) run("pg_ctl", ["-D", cluster, "-m", "fast", "-w", "stop"]);
      if (temp) clean(temp);
    });

    async function dbFixture(t) {
      const database = `fixture_${++databaseCount}`;
      const admin = await connect("postgres");
      try {
        await admin.query(`create database ${database}`);
      } finally {
        await admin.end();
      }
      const client = await connect(database);
      t.after(() => client.end());
      const root = path.join(temp, database);
      fixture(root);
      fs.cpSync(
        path.join(repoRoot, "db/migrations"),
        path.join(root, "db/migrations"),
        { recursive: true },
      );
      return { client, root };
    }

    test("seed uses the merged catalog without attaching historical Mealime ratings to adaptations", async (t) => {
      const { client, root } = await dbFixture(t);
      snapshot(root, "weeknight-dinners", "new-dinner");
      fs.writeFileSync(
        path.join(root, "db/seed/user-ratings.csv"),
        "slug,name,rating,is_pro,in_catalog,variant_id,recipe_id\nnew-dinner,Example,5,False,yes,42,42\n",
      );
      const { recipes, ratings } = await seedDatabase(client, root);
      assert.equal(recipes.inserted, 3);
      assert.deepEqual(ratings, { loaded: 0, skipped: 1 });
      const { rows } =
        await client.query(`select cookbook_book, cookbook_source,
        servings, mealime_id, community_rating, community_rating_count, source_url, yield
        from recipes where slug = 'new-dinner'`);
      assert.deepEqual(rows, [
        {
          cookbook_book: "weeknight-dinners",
          cookbook_source: "Weeknight Dinners, p. 13",
          servings: 3,
          mealime_id: null,
          community_rating: null,
          community_rating_count: null,
          source_url: null,
          yield: null,
        },
      ]);
      await assert.rejects(
        client.query(
          "update recipes set servings = 0 where slug = 'new-dinner'",
        ),
        /recipes_servings_check/,
      );
    });

    test("database ownership checks protect retained legacy and cookbook slugs", async (t) => {
      const { client, root } = await dbFixture(t);
      const firstBook = snapshot(root, "book-a", "new-dinner");
      await seedDatabase(client, root);
      updateBase(root, [recipe("older")]);
      const reusedLegacy = snapshot(root, "book-a", "weeknight");
      await assert.rejects(
        syncCatalog(client, loadCatalog(root), { dryRun: true }),
        /Slug weeknight belongs to Mealime ID 42, not cookbook folder "book-a"/,
      );
      fs.unlinkSync(reusedLegacy);
      fs.unlinkSync(firstBook);
      const moved = snapshot(root, "book-b", "new-dinner");
      await assert.rejects(
        syncCatalog(client, loadCatalog(root)),
        /Slug new-dinner belongs to cookbook folder "book-a", not cookbook folder "book-b"/,
      );
      fs.unlinkSync(moved);
      edit(root, "new-dinner", recipe("new-dinner"));
      await assert.rejects(
        syncCatalog(client, loadCatalog(root)),
        /Slug new-dinner belongs to cookbook folder "book-a", not a non-cookbook recipe/,
      );
      const { rows } = await client.query(
        "select slug, cookbook_book, mealime_id from recipes order by slug",
      );
      assert.deepEqual(rows, [
        { slug: "new-dinner", cookbook_book: "book-a", mealime_id: null },
        { slug: "older", cookbook_book: null, mealime_id: null },
        { slug: "weeknight", cookbook_book: null, mealime_id: 42 },
      ]);
    });

    test("an interrupted or invalid WebP upload blocks all production catalog writes until verified", async (t) => {
      const { client, root } = await dbFixture(t);
      await seedDatabase(client, root);
      const ingredients = [
        {
          name: "new ingredient",
          quantity: 1,
          unit: null,
          display: "1 new ingredient",
        },
      ];
      snapshot(root, "book-a", "one", cookbookRecipe("one", { ingredients }));
      snapshot(root, "book-a", "two", cookbookRecipe("two", { ingredients }));
      snapshot(
        root,
        "book-a",
        "three",
        cookbookRecipe("three", { ingredients }),
      );
      updateClasses(root, [
        "lime,Produce,Fridge",
        "old item,Produce,Fridge",
        "new ingredient,Produce,Fridge",
      ]);
      const catalog = loadCatalog(root);
      const checks = [];
      let artwork = "partial";
      const fetchImpl = async (url, options) => {
        const pathname = new URL(url).pathname;
        assert.equal(
          new URL(url).hostname,
          "waxuaeksz3deu1yk.public.blob.vercel-storage.com",
        );
        assert.equal(options.method, "HEAD");
        assert.equal(options.redirect, "error");
        assert.ok(options.signal instanceof AbortSignal);
        checks.push(pathname);
        if (artwork === "partial" && pathname === "/two.webp")
          return new Response(null, { status: 404 });
        return new Response(null, {
          headers: {
            "Content-Type":
              artwork === "invalid" && pathname === "/three.webp"
                ? "image/jpeg"
                : "image/webp",
            "Content-Length": "200",
          },
        });
      };
      const options = { production: true, fetchImpl };
      const preview = await syncCatalog(client, catalog, {
        ...options,
        dryRun: true,
      });
      assert.equal(preview.recipes.inserted, 3);
      assert.deepEqual(checks, []);
      await assert.rejects(
        syncCatalog(client, catalog, options),
        /Missing published cookbook artwork: two/,
      );
      const state = async () =>
        (
          await client.query(`select
        (select count(*)::int from recipes where cookbook_book is not null) as recipes,
        (select count(*)::int from ingredient_departments where name = 'new ingredient') as departments,
        (select count(*)::int from ingredient_locations where name = 'new ingredient') as locations`)
        ).rows[0];
      assert.deepEqual(await state(), {
        recipes: 0,
        departments: 0,
        locations: 0,
      });
      assert.deepEqual(checks, ["/one.webp", "/three.webp", "/two.webp"]);
      artwork = "invalid";
      await assert.rejects(
        syncCatalog(client, catalog, options),
        /three: expected a nonempty public WebP/,
      );
      assert.deepEqual(await state(), {
        recipes: 0,
        departments: 0,
        locations: 0,
      });
      artwork = "verified";
      assert.deepEqual(await syncCatalog(client, catalog, options), preview);
      assert.deepEqual(await state(), {
        recipes: 3,
        departments: 1,
        locations: 1,
      });
      const repeat = await syncCatalog(client, catalog, options);
      assert.deepEqual(repeat.recipes, {
        inserted: 0,
        updated: 0,
        unchanged: 5,
        retained: 0,
      });
    });

    test("sync is previewable and idempotent, preserves IDs and user data, and retains absent slugs", async (t) => {
      const { client, root } = await dbFixture(t);
      edit(root, "weeknight", { name: "Edited in seed" });
      fs.writeFileSync(
        path.join(root, "db/seed/user-ratings.csv"),
        "slug,name,rating,is_pro,in_catalog,variant_id,recipe_id\nweeknight,Example,5,False,yes,42,42\n",
      );
      const firstSeed = await seedDatabase(client, root);
      assert.equal(firstSeed.recipes.inserted, 2);
      assert.deepEqual(firstSeed.ratings, { loaded: 1, skipped: 0 });
      const {
        rows: [original],
      } = await client.query("select * from recipes where slug = 'weeknight'");
      assert.equal(original.name, "Edited in seed");
      await client.query(`
      insert into meal_plans (week_start) values ('2026-12-21');
      insert into meal_plan_entries (meal_plan_id, recipe_id, cooked)
      select 1, id, true from recipes where slug = 'weeknight';
      insert into recipe_notes (recipe_id, entry_id, note)
      select recipe_id, id, 'A note' from meal_plan_entries;
      insert into recipe_ratings (recipe_id, entry_id, rating)
      select recipe_id, id, 'liked' from meal_plan_entries;
      insert into grocery_items (meal_plan_id, name, display, checked) values (1, 'lime', 'Lime', true);
      insert into settings values ('novelty', '0.3');`);
      const userData = () =>
        Promise.all(
          [
            "meal_plans",
            "meal_plan_entries",
            "recipe_ratings",
            "recipe_notes",
            "grocery_items",
            "settings",
          ].map(
            async (table) =>
              (await client.query(`select * from ${table} order by 1`)).rows,
          ),
        );
      const initialUserData = await userData();
      await assert.rejects(
        seedDatabase(client, root),
        /only for empty databases/,
      );

      fs.unlinkSync(path.join(root, "db/recipe-edits/weeknight.json"));
      updateBase(root, [recipe("renamed", { mealime_id: 42 })]);
      await assert.rejects(
        syncCatalog(client, loadCatalog(root), { dryRun: true }),
        /belongs to weeknight, not renamed/,
      );
      updateBase(root, [recipe("weeknight", { mealime_id: 42 })]);
      edit(root, "weeknight", {
        name: "Edited for sync",
        proteins: [],
        instructions: [{ text: "Add salt." }],
      });
      edit(root, "new-recipe", recipe("new-recipe"));
      updateClasses(root, [
        '"lime",Frozen,Freezer',
        '"salt","Pantry Staples",Bench',
      ]);
      const catalog = loadCatalog(root);
      const expected = {
        recipes: { inserted: 1, updated: 1, unchanged: 0, retained: 1 },
        departments: { inserted: 1, updated: 1, unchanged: 0, deleted: 1 },
        locations: { inserted: 1, updated: 1, unchanged: 0, deleted: 1 },
      };
      const state = async () =>
        (
          await client.query(`select
      (select jsonb_agg(r order by slug) from recipes r) as recipes,
      (select jsonb_agg(d order by name) from ingredient_departments d) as departments,
      (select jsonb_agg(l order by name) from ingredient_locations l) as locations,
      (select last_value from recipes_id_seq) as sequence`)
        ).rows[0];
      const beforeDryRun = await state();
      assert.deepEqual(
        await syncCatalog(client, catalog, { dryRun: true }),
        expected,
      );
      assert.deepEqual(await state(), beforeDryRun);
      assert.deepEqual(await syncCatalog(client, catalog), expected);
      const synced = await state();
      assert.deepEqual(
        synced.recipes.map((r) => r.slug),
        ["new-recipe", "older", "weeknight"],
      );
      const changed = synced.recipes[2];
      assert.equal(String(changed.id), original.id);
      assert.equal(Date.parse(changed.created_at), +original.created_at);
      assert.equal(changed.name, "Edited for sync");
      assert.deepEqual(changed.proteins, []);
      assert.deepEqual(changed.instructions, [{ text: "Add salt." }]);
      assert.deepEqual(synced.departments, [
        { name: "lime", department: "Frozen" },
        { name: "salt", department: "Pantry Staples" },
      ]);
      assert.deepEqual(synced.locations, [
        { name: "lime", location: "Freezer" },
        { name: "salt", location: "Bench" },
      ]);
      assert.deepEqual(await syncCatalog(client, catalog), {
        recipes: { inserted: 0, updated: 0, unchanged: 2, retained: 1 },
        departments: { inserted: 0, updated: 0, unchanged: 2, deleted: 0 },
        locations: { inserted: 0, updated: 0, unchanged: 2, deleted: 0 },
      });
      assert.deepEqual(await state(), synced);
      assert.deepEqual(await userData(), initialUserData);
    });

    test("a classification write failure rolls back recipes and departments", async (t) => {
      const { client, root } = await dbFixture(t);
      await seedDatabase(client, root);
      await client.query(
        "alter table ingredient_locations add constraint valid_location check (location <> 'invalid')",
      );
      edit(root, "weeknight", { name: "Should roll back" });
      updateClasses(root, ["lime,Frozen,invalid"]);
      await assert.rejects(
        syncCatalog(client, loadCatalog(root)),
        /valid_location/,
      );
      const { rows } = await client.query(`select name,
      (select department from ingredient_departments where name = 'lime') as department,
      (select location from ingredient_locations where name = 'lime') as location
      from recipes where slug = 'weeknight'`);
      assert.deepEqual(rows, [
        { name: "weeknight", department: "Produce", location: "Fridge" },
      ]);
    });

    test("the full repository catalog seeds and then syncs without changes", async (t) => {
      const { client } = await dbFixture(t);
      const catalog = loadCatalog();
      const seeded = await seedDatabase(client);
      assert.equal(seeded.recipes.inserted, catalog.recipes.length);
      assert.equal(seeded.departments.inserted, catalog.classifications.length);
      const { recipes, departments, locations } = await syncCatalog(
        client,
        catalog,
      );
      assert.deepEqual(recipes, {
        inserted: 0,
        updated: 0,
        unchanged: catalog.recipes.length,
        retained: 0,
      });
      for (const group of [departments, locations]) {
        assert.deepEqual(group, {
          inserted: 0,
          updated: 0,
          unchanged: catalog.classifications.length,
          deleted: 0,
        });
      }
    });

    test("sync requires migrations and seed refuses user-only data before migrating", async (t) => {
      const { client, root } = await dbFixture(t);
      const catalog = loadCatalog(root);
      await assert.rejects(syncCatalog(client, catalog), /not migrated/);
      await client.query(
        "create table settings (key text, value jsonb); insert into settings values ('keep', 'true');",
      );
      await assert.rejects(
        seedDatabase(client, root),
        /settings.*already contains data/,
      );
      const { rows } = await client.query(
        "select to_regclass('public.pgmigrations') as migrations, * from settings",
      );
      assert.deepEqual(rows, [{ migrations: null, key: "keep", value: true }]);
    });
  },
);
