import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { importCookbooks, readCookbookOwners } from "./import-cookbooks.mjs";
import {
  loadCatalog,
  loadClassifications,
  repoRoot,
} from "./recipe-catalog.mjs";

const book = "fixture-book";
const approval = { name: "yuzu", department: "Produce", location: "Fridge" };
const originalCsv = '"name","department","location"\r\n"lime",Produce,Fridge';

function recipe(slug, names = ["lime"]) {
  return {
    slug,
    name: slug.replaceAll("-", " "),
    source: "Fixture Book, p. 10",
    servings: 3,
    proteins: [],
    total_time_minutes: 30,
    ingredients: names.map((name) => ({
      name,
      quantity: 1,
      unit: null,
      display: `1 ${name}`,
    })),
    instructions: [
      { text: "Combine and serve.", amounts: names.map((name) => `1 ${name}`) },
    ],
  };
}

function fixture(t, readOwners = async () => []) {
  const base = fs.realpathSync(
    fs.mkdtempSync(
      path.join(process.env.PA_SCRATCH_DIR ?? os.tmpdir(), "cookbook-import-"),
    ),
  );
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, "limeaid");
  const recipesRoot = path.join(base, "recipes");
  const csv = path.join(root, "db/seed/ingredient-classifications.csv");
  const inputs = [];
  const write = (file, contents) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, contents);
    return file;
  };
  const draft = (record, cookbook = book, raw = JSON.stringify(record)) => {
    const file = write(
      path.join(recipesRoot, cookbook, `${record.slug}.json`),
      raw,
    );
    if (!inputs.includes(file)) inputs.push(file);
    return file;
  };
  const snapshot = (slug, cookbook = book) =>
    path.join(root, "db/cookbook-recipes", cookbook, `${slug}.json`);
  const approved = (rows = [approval]) =>
    write(path.join(base, "approved.json"), JSON.stringify(rows));
  const artwork = (slug, ext = "jpeg") =>
    write(
      path.join(recipesRoot, "illustrations", `${slug}.${ext}`),
      "fixture sketch",
    );
  // Unit tests don't require the private sibling checkout. The integration
  // case below exercises the actual validator with the same synthetic data.
  const validate = async ({ inputs }) => ({
    findings: [],
    recipes: inputs.map((file) => {
      const draft = JSON.parse(fs.readFileSync(file));
      const prior = snapshot(draft.slug, path.basename(path.dirname(file)));
      const status = !fs.existsSync(prior)
        ? "new"
        : isDeepStrictEqual(draft, JSON.parse(fs.readFileSync(prior)))
          ? "unchanged"
          : "modified";
      return { file, status, slug: draft.slug };
    }),
  });
  fs.mkdirSync(recipesRoot, { recursive: true });
  write(csv, originalCsv);
  return {
    root,
    recipesRoot,
    inputs,
    readOwners,
    validate,
    csv,
    write,
    draft,
    snapshot,
    approved,
    artwork,
  };
}

test("preview lists new recipes, deduplicated approvals and missing sketches without writing", async (t) => {
  const f = fixture(t, async (slugs) => {
    assert.deepEqual(slugs, ["first-dish", "second-dish"]);
    return [];
  });
  f.draft(recipe("first-dish", ["lime", "yuzu"]));
  f.draft(recipe("second-dish", ["yuzu"]), "another-book");
  const artwork = f.artwork("first-dish", "png");
  const plan = await importCookbooks({ ...f, approvedFile: f.approved() });
  assert.equal(plan.mode, "dry-run");
  assert.equal(plan.errors, 0);
  assert.deepEqual(
    plan.recipes.map(({ status, book, artwork }) => [status, book, artwork]),
    [
      ["new", "fixture-book", artwork],
      ["new", "another-book", null],
    ],
  );
  assert.deepEqual(plan.missingArtwork, ["second-dish"]);
  assert.deepEqual(plan.classificationAdditions, [approval]);
  assert.deepEqual(plan.written, []);
  assert.equal(fs.existsSync(path.join(f.root, "db/cookbook-recipes")), false);
  assert.equal(fs.readFileSync(f.csv, "utf8"), originalCsv);
});

test("apply preserves raw author JSON and existing CSV bytes; repeats never update snapshots", async (t) => {
  const f = fixture(t);
  const first = recipe("first-dish", ["lime", "yuzu"]);
  const second = recipe("second-dish", ["yuzu"]);
  const raw = `${JSON.stringify(first, null, "\t").replaceAll("\n", "\r\n")}\r\n`;
  f.draft(first, book, raw);
  f.draft(second);
  const args = { ...f, apply: true, approvedFile: f.approved() };
  const applied = await importCookbooks(args);
  assert.equal(applied.errors, 0);
  assert.deepEqual(applied.written, [
    "db/cookbook-recipes/fixture-book/first-dish.json",
    "db/cookbook-recipes/fixture-book/second-dish.json",
  ]);
  assert.equal(fs.readFileSync(f.snapshot(first.slug), "utf8"), raw);
  const csv = `${originalCsv}\r\n"yuzu","Produce","Fridge"\r\n`;
  assert.equal(fs.readFileSync(f.csv, "utf8"), csv);
  assert.deepEqual(loadClassifications(f.root), [
    { name: "lime", department: "Produce", location: "Fridge" },
    approval,
  ]);

  const sameOwner = async () => [{ slug: first.slug, cookbook_book: book }];
  const repeated = await importCookbooks({ ...args, readOwners: sameOwner });
  assert.equal(repeated.errors, 0);
  assert.deepEqual(
    repeated.recipes.map(({ status }) => status),
    ["unchanged", "unchanged"],
  );
  assert.deepEqual(repeated.written, []);
  assert.deepEqual(repeated.classificationAdditions, []);

  f.draft({
    ...first,
    ingredients: [
      { name: "unknown", quantity: null, unit: null, display: "unknown" },
    ],
  });
  const modified = await importCookbooks({ ...args, readOwners: sameOwner });
  assert.equal(modified.errors, 0);
  assert.deepEqual(
    modified.recipes.map(({ status }) => status),
    ["modified", "unchanged"],
  );
  assert.deepEqual(modified.written, []);
  assert.equal(fs.readFileSync(f.snapshot(first.slug), "utf8"), raw);
  assert.equal(fs.readFileSync(f.csv, "utf8"), csv);
});

test("missing or invalid approvals block the entire batch", async (t) => {
  const f = fixture(t);
  f.draft(recipe("known-dish"));
  f.draft(recipe("unknown-dish", ["yuzu", "kumara"]));
  const checked = await importCookbooks({
    ...f,
    apply: true,
    approvedFile: f.approved(),
  });
  assert.deepEqual(checked.classificationAdditions, [approval]);
  assert.match(
    checked.findings.find(({ code }) => code === "missing-classification")
      .message,
    /kumara/,
  );
  const invalid = await importCookbooks({
    ...f,
    apply: true,
    approvedFile: f.approved([{ ...approval, location: "Invented" }]),
  });
  assert.match(
    invalid.findings.at(-1).message,
    /existing department and location/,
  );
  const unexpected = await importCookbooks({
    ...f,
    apply: true,
    approvedFile: f.approved([{ ...approval, name: "unused" }]),
  });
  assert.match(unexpected.findings.at(-1).message, /not required/);
  assert.equal(fs.existsSync(f.snapshot("known-dish")), false);
  assert.equal(fs.existsSync(f.snapshot("unknown-dish")), false);
  assert.equal(fs.readFileSync(f.csv, "utf8"), originalCsv);
});

test("database ownership gates retained rows, including a same-book slug without a snapshot", async (t) => {
  const owners = [
    { slug: "legacy-dish", cookbook_book: null },
    { slug: "other-book-dish", cookbook_book: "another-book" },
    { slug: "same-book-dish", cookbook_book: book },
  ];
  const f = fixture(t, async () => owners);
  f.draft(recipe("new-dish"));
  for (const { slug } of owners) f.draft(recipe(slug));
  const plan = await importCookbooks({ ...f, apply: true });
  assert.deepEqual(
    plan.recipes.map(({ status }) => status),
    ["new", "conflict", "conflict", "conflict"],
  );
  assert.match(plan.findings[0].message, /non-cookbook/);
  assert.match(plan.findings[1].message, /another-book/);
  assert.match(plan.findings[2].message, /no matching snapshot/);
  assert.equal(plan.errors, 3);
  assert.equal(fs.existsSync(f.snapshot("new-dish")), false);
  assert.equal(fs.readFileSync(f.csv, "utf8"), originalCsv);
});

test("ownership lookup is local and read-only", async () => {
  const queries = [];
  const rows = [{ slug: "new-dish", cookbook_book: "another-book" }];
  let ended = false;
  const result = await readCookbookOwners(["new-dish"], "/fixture", (root) => {
    assert.equal(root, "/fixture");
    return {
      connect: async () => {},
      query: async (...args) => {
        queries.push(args);
        if (args[0].includes("inet_server_addr"))
          return { rows: [{ local: true }] };
        if (args[0].includes("cookbook_book")) return { rows };
      },
      end: async () => {
        ended = true;
      },
    };
  });
  assert.deepEqual(result, rows);
  assert.deepEqual(queries, [
    ["begin isolation level repeatable read read only"],
    ["select inet_server_addr() is null as local"],
    [
      "select slug, cookbook_book from public.recipes where slug = any($1::text[])",
      [["new-dish"]],
    ],
    ["commit"],
  ]);
  assert.equal(ended, true);
});

test("ownership lookup failures block writes rather than assuming the slug is free", async (t) => {
  const f = fixture(t, async () => {
    throw new Error("fixture DB unavailable");
  });
  f.draft(recipe("new-dish"));
  const result = await importCookbooks({ ...f, apply: true });
  assert.equal(result.errors, 1);
  assert.match(result.findings[0].message, /fixture DB unavailable/);
  assert.equal(fs.existsSync(f.snapshot("new-dish")), false);
});

test("a symlinked snapshot destination fails validation without modifying its target or the CSV", async (t) => {
  const f = fixture(t);
  const author = f.draft(recipe("new-dish", ["yuzu"]));
  const parent = path.dirname(f.snapshot("new-dish"));
  const empty = path.join(f.recipesRoot, "empty");
  fs.mkdirSync(empty);
  fs.mkdirSync(path.dirname(parent), { recursive: true });
  fs.symlinkSync(empty, parent, "dir");
  const result = await importCookbooks({
    ...f,
    apply: true,
    approvedFile: f.approved(),
  });
  assert.equal(result.errors, 1);
  assert.equal(result.findings[0].code, "snapshot-destination");
  assert.equal(
    fs.readFileSync(author, "utf8"),
    JSON.stringify(recipe("new-dish", ["yuzu"])),
  );
  assert.equal(fs.readFileSync(f.csv, "utf8"), originalCsv);
  assert.deepEqual(fs.readdirSync(empty), []);
});

test("apply rejects changes to author JSON made during ownership lookup", async (t) => {
  const f = fixture(t);
  const file = f.draft(recipe("new-dish", ["yuzu"]));
  const result = await importCookbooks({
    ...f,
    apply: true,
    approvedFile: f.approved(),
    readOwners: async () => {
      fs.writeFileSync(file, "{}");
      return [];
    },
  });
  assert.equal(result.errors, 1);
  assert.match(result.findings[0].message, /changed; preview again/);
  assert.equal(fs.existsSync(f.snapshot("new-dish")), false);
  assert.equal(fs.readFileSync(f.csv, "utf8"), originalCsv);
});

const sibling = path.join(repoRoot, "..", "recipes");
const validatorFiles = [
  "validate-recipes.mjs",
  "recipe-checks.mjs",
  "recipe.schema.json",
];

test(
  "the sibling validator rejects malformed and duplicate selections, rechecks snapshots and flags possible renames",
  {
    skip: !validatorFiles.every((file) =>
      fs.existsSync(path.join(sibling, file)),
    ),
  },
  async (t) => {
    const f = fixture(t);
    for (const file of validatorFiles)
      fs.copyFileSync(path.join(sibling, file), path.join(f.recipesRoot, file));
    fs.mkdirSync(path.join(f.root, "web"));
    fs.symlinkSync(
      path.join(repoRoot, "web/scripts"),
      path.join(f.root, "web/scripts"),
      "dir",
    );
    const { slug, name, ingredients, instructions } = recipe("legacy-dish");
    f.write(path.join(f.root, "db/seed/seasonality.csv"), '"slug","score"\n');
    f.write(
      path.join(f.root, "db/seed/recipes.jsonl"),
      JSON.stringify({ slug, name, ingredients, instructions }) + "\n",
    );
    const first = recipe("first-dish");
    const file = f.draft(first);
    const bad = f.draft({ ...recipe("bad-dish"), servings: 0 });
    const args = { ...f, validate: undefined, apply: true };
    const invalid = await importCookbooks(args);
    assert.ok(
      invalid.findings.some(
        ({ pointer, severity }) =>
          pointer === "/servings" && severity === "error",
      ),
    );
    assert.equal(fs.existsSync(f.snapshot(first.slug)), false);
    const duplicate = await importCookbooks({ ...args, inputs: [file, file] });
    assert.ok(
      duplicate.findings.some(({ code }) => code === "duplicate-input"),
    );
    assert.equal(fs.existsSync(f.snapshot(first.slug)), false);
    const firstImport = await importCookbooks({ ...args, inputs: [file] });
    assert.equal(firstImport.errors, 0, JSON.stringify(firstImport.findings));
    assert.equal(firstImport.written.length, 1);
    const imported = loadCatalog(f.root).recipes.find(
      ({ slug }) => slug === first.slug,
    );
    assert.equal(imported.cookbook_book, book);
    assert.equal(imported.cookbook_source, first.source);
    assert.equal(imported.mealime_id, null);
    const repeat = await importCookbooks({ ...args, inputs: [file] });
    assert.equal(repeat.errors, 0, JSON.stringify(repeat.findings));
    assert.deepEqual(
      repeat.recipes.map(({ status }) => status),
      ["unchanged"],
    );
    fs.unlinkSync(file);
    fs.unlinkSync(bad);
    const renamed = f.draft({ ...first, slug: "renamed-dish" }, "another-book");
    const rename = await importCookbooks({ ...args, inputs: [renamed] });
    assert.equal(rename.errors, 0);
    assert.deepEqual(
      rename.recipes.map(({ status }) => status),
      ["review"],
    );
    assert.deepEqual(rename.written, []);
    assert.equal(fs.existsSync(f.snapshot(first.slug)), true);
  },
);

test("the CLI advertises preview by default and requires explicit apply", () => {
  const file = fileURLToPath(new URL("import-cookbooks.mjs", import.meta.url));
  const help = spawnSync(process.execPath, [file, "--help"], {
    encoding: "utf8",
  });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /Dry-run is the default/);
  const incompatible = spawnSync(
    process.execPath,
    [file, "--apply", "--dry-run"],
    { encoding: "utf8" },
  );
  assert.equal(incompatible.status, 1);
  assert.match(incompatible.stderr, /Choose either --apply or --dry-run/);
});
