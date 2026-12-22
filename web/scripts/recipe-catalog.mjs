import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

// Keep the source fields and PostgreSQL types together. IDs and created_at
// aren't catalog fields; Postgres assigns them only when inserting a recipe.
const legacyRecipeColumns = {
  slug: "text",
  mealime_id: "integer",
  name: "text",
  source_url: "text",
  category: "text",
  proteins: "text[]",
  total_time_minutes: "integer",
  yield: "text",
  community_rating: "real",
  community_rating_count: "integer",
  ingredients: "jsonb",
  instructions: "jsonb",
};
const legacyFields = Object.keys(legacyRecipeColumns);
export const recipeColumns = {
  ...legacyRecipeColumns,
  cookbook_book: "text",
  cookbook_source: "text",
  servings: "integer",
  seasonality: "real",
};

const cookbookDir = "db/cookbook-recipes";
const authorFields = [
  "slug",
  "name",
  "source",
  "servings",
  "proteins",
  "total_time_minutes",
  "ingredients",
  "instructions",
];
const cookbookProteins = new Set([
  "chicken",
  "beef",
  "pork",
  "lamb",
  "turkey",
  "seafood",
  "tofu",
]);

const isSlug = (value) =>
  typeof value === "string" && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value);
const isObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const isText = (value) => typeof value === "string" && !value.includes("\0");
const isNonblank = (value) => isText(value) && value.trim().length > 0;
const isInteger = (value) =>
  Number.isInteger(value) && value >= 0 && value <= 2147483647;
const isArrayOf = (value, check) => Array.isArray(value) && value.every(check);

function readJson(text, label) {
  try {
    const value = JSON.parse(text);
    if (isObject(value)) return value;
  } catch (error) {
    throw new Error(`${label}: ${error.message}`);
  }
  throw new Error(`${label}: expected a JSON object.`);
}

function checkFields(value, fields, label) {
  for (const field of Object.keys(value)) {
    if (!fields.includes(field)) {
      throw new Error(
        `${label}: unknown recipe field ${JSON.stringify(field)}.`,
      );
    }
  }
}

function validateRecipe(record, label, { cookbook = false } = {}) {
  const check = (field, valid, expected) => {
    if (!valid) throw new Error(`${label}: ${field} must be ${expected}.`);
  };
  check("slug", isSlug(record.slug), "a lowercase, hyphen-separated slug");
  check("name", isNonblank(record.name), "nonblank text");

  for (const field of ["source_url", "category", "yield"]) {
    check(
      field,
      record[field] == null || isNonblank(record[field]),
      "text or null",
    );
  }
  for (const field of [
    "mealime_id",
    "total_time_minutes",
    "community_rating_count",
  ]) {
    check(
      field,
      record[field] == null ||
        (isInteger(record[field]) && (!cookbook || record[field] > 0)),
      `a ${cookbook ? "positive" : "nonnegative"} 32-bit integer or null`,
    );
  }
  const rating = record.community_rating;
  check(
    "community_rating",
    rating == null || (Number.isFinite(rating) && rating >= 0 && rating <= 5),
    "a number between 0 and 5 or null",
  );
  if (cookbook) {
    check(
      "servings",
      isInteger(record.servings) && record.servings > 0,
      "a positive 32-bit integer",
    );
    check(
      "proteins",
      isArrayOf(record.proteins, (protein) => cookbookProteins.has(protein)) &&
        new Set(record.proteins).size === record.proteins.length,
      `an array of distinct protein names (${[...cookbookProteins].join(", ")})`,
    );
  } else {
    check(
      "proteins",
      !Object.hasOwn(record, "proteins") ||
        isArrayOf(record.proteins, isNonblank),
      "an array of protein names",
    );
  }

  const array = (value) =>
    Array.isArray(value) && (!cookbook || value.length > 0);
  const arrayDescription = cookbook ? "a nonempty array" : "an array";
  check("ingredients", array(record.ingredients), arrayDescription);
  for (const [i, ingredient] of record.ingredients.entries()) {
    const field = `ingredients[${i}]`;
    check(field, isObject(ingredient), "an object");
    if (cookbook) {
      checkFields(
        ingredient,
        ["name", "quantity", "unit", "display"],
        `${label}: ${field}`,
      );
    }
    const { name, quantity, unit, display } = ingredient;
    check(`${field}.name`, isNonblank(name), "nonblank text");
    check(
      `${field}.quantity`,
      quantity === null ||
        (Number.isFinite(quantity) &&
          (cookbook ? quantity > 0 : quantity >= 0)),
      `a ${cookbook ? "positive" : "nonnegative"} number or null`,
    );
    check(`${field}.unit`, unit === null || isNonblank(unit), "text or null");
    if (cookbook && quantity === null) {
      check(`${field}.unit`, unit === null, "null when quantity is null");
    }
    check(`${field}.display`, isNonblank(display), "nonblank text");
  }

  check("instructions", array(record.instructions), arrayDescription);
  for (const [i, step] of record.instructions.entries()) {
    const field = `instructions[${i}]`;
    check(field, isObject(step), "an object");
    if (cookbook) checkFields(step, ["text", "amounts"], `${label}: ${field}`);
    // The generated catalog has a legacy amounts-only step and blank amounts.
    check(
      `${field}.text`,
      cookbook ? isNonblank(step.text) : isText(step.text),
      cookbook ? "nonblank text" : "text",
    );
    check(
      `${field}.amounts`,
      step.amounts === null ||
        (!cookbook && step.amounts === undefined) ||
        isArrayOf(step.amounts, cookbook ? isNonblank : isText),
      "an array of text or null",
    );
  }

  return Object.fromEntries(
    Object.keys(recipeColumns).map((field) => [
      field,
      record[field] ?? (field === "proteins" ? [] : null),
    ]),
  );
}

// Keep seed + edits separately available to the authoring validator, which
// handles published snapshots as distinct owners rather than legacy recipes.
export function loadRecipes(root = repoRoot) {
  const baseFile = "db/seed/recipes.jsonl";
  const records = new Map();
  for (const [i, line] of fs
    .readFileSync(path.join(root, baseFile), "utf8")
    .split(/\r?\n/)
    .entries()) {
    if (!line.trim()) continue;
    const label = `${baseFile}:${i + 1}`;
    const record = readJson(line, label);
    checkFields(record, legacyFields, label);
    if (!isSlug(record.slug)) throw new Error(`${label}: invalid slug.`);
    if (records.has(record.slug))
      throw new Error(`${label}: duplicate slug ${record.slug}.`);
    records.set(record.slug, { record, label });
  }
  if (!records.size) throw new Error(`${baseFile}: no generated recipes.`);

  const editDir = "db/recipe-edits";
  const edits = path.join(root, editDir);
  if (fs.existsSync(edits)) {
    for (const filename of fs.readdirSync(edits).sort()) {
      if (!filename.endsWith(".json")) continue;
      const slug = filename.slice(0, -5);
      const label = `${editDir}/${filename}`;
      if (!isSlug(slug)) throw new Error(`${label}: invalid filename slug.`);
      const edit = readJson(
        fs.readFileSync(path.join(edits, filename), "utf8"),
        label,
      );
      checkFields(edit, legacyFields, label);
      const base = records.get(slug);
      if ((Object.hasOwn(edit, "slug") || !base) && edit.slug !== slug) {
        throw new Error(
          `${label}: slug must match the filename; slugs cannot be renamed in edits.`,
        );
      }
      records.set(slug, { record: { ...base?.record, ...edit }, label });
    }
  }

  const mealimeIds = new Map();
  return [...records.values()].map(({ record, label }) => {
    const recipe = validateRecipe(record, label);
    if (recipe.mealime_id !== null) {
      const existing = mealimeIds.get(recipe.mealime_id);
      if (existing) {
        throw new Error(
          `${label}: Mealime ID ${recipe.mealime_id} is already assigned to ${existing}.`,
        );
      }
      mealimeIds.set(recipe.mealime_id, recipe.slug);
    }
    return recipe;
  });
}

const cookbookPath = (book, slug) => `${cookbookDir}/${book}/${slug}.json`;

export function mapCookbookRecipe(
  raw,
  { book, slug, label = cookbookPath(book, slug) },
) {
  if (!isObject(raw)) throw new Error(`${label}: expected a JSON object.`);
  checkFields(raw, authorFields, label);
  if (!isNonblank(book) || book.startsWith(".") || /[/\\]/.test(book)) {
    throw new Error(`${label}: expected a cookbook folder name.`);
  }
  if (!isSlug(slug) || raw.slug !== slug) {
    throw new Error(`${label}: slug must be lowercase and match the filename.`);
  }
  const { source, ...recipe } = raw;
  if (source != null && !isText(source)) {
    throw new Error(`${label}: source must be text or null.`);
  }
  return validateRecipe(
    {
      ...recipe,
      cookbook_book: book,
      cookbook_source: isNonblank(source) ? source : null,
    },
    label,
    { cookbook: true },
  );
}

export function loadCookbookRecipes(root = repoRoot) {
  const directory = path.join(root, cookbookDir);
  const info = fs.lstatSync(directory, { throwIfNoEntry: false });
  if (!info) return [];
  if (!info.isDirectory())
    throw new Error(`${cookbookDir}: expected a directory.`);
  const entries = (dir) =>
    fs
      .readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name));
  const recipes = new Map();
  for (const book of entries(directory)) {
    if (book.name.startsWith(".")) continue;
    if (!book.isDirectory()) {
      if (book.name.endsWith(".json") || book.isSymbolicLink()) {
        throw new Error(
          `${cookbookDir}/${book.name}: expected <book>/<slug>.json.`,
        );
      }
      continue;
    }
    for (const file of entries(path.join(directory, book.name))) {
      if (!file.name.endsWith(".json")) continue;
      const slug = file.name.slice(0, -5);
      const label = cookbookPath(book.name, slug);
      if (!file.isFile())
        throw new Error(`${label}: expected a regular JSON file.`);
      const raw = readJson(
        fs.readFileSync(path.join(root, label), "utf8"),
        label,
      );
      const recipe = mapCookbookRecipe(raw, { book: book.name, slug, label });
      const previous = recipes.get(slug);
      if (previous) {
        throw new Error(
          `${label}: slug ${slug} is already owned by ${cookbookPath(previous.cookbook_book, slug)}.`,
        );
      }
      recipes.set(slug, recipe);
    }
  }
  return [...recipes.values()];
}

const csvField = '("(?:[^"]|"")*"|[^",]*)';
const csvLine = new RegExp(`^${Array(3).fill(csvField).join(",")}$`);

export function parseClassifications(
  text,
  file = "db/seed/ingredient-classifications.csv",
) {
  const rows = [];
  const names = new Set();
  const lines = text.split(/\r?\n/);
  for (const [i, line] of lines.entries()) {
    if (i && !line.trim()) continue;
    const label = `${file}:${i + 1}`;
    const match = csvLine.exec(line);
    if (!match) throw new Error(`${label}: expected three CSV fields.`);
    const [name, department, location] = match
      .slice(1)
      .map((value) =>
        value.startsWith('"')
          ? value.slice(1, -1).replaceAll('""', '"')
          : value,
      );
    if (i === 0) {
      if (
        name !== "name" ||
        department !== "department" ||
        location !== "location"
      ) {
        throw new Error(
          `${label}: expected name, department, location header.`,
        );
      }
      continue;
    }
    if (![name, department, location].every(isNonblank)) {
      throw new Error(
        `${label}: name, department, and location must be nonblank.`,
      );
    }
    if (names.has(name))
      throw new Error(`${label}: duplicate classification for ${name}.`);
    names.add(name);
    rows.push({ name, department, location });
  }
  return rows;
}

export function loadClassifications(root = repoRoot) {
  const file = "db/seed/ingredient-classifications.csv";
  return parseClassifications(
    fs.readFileSync(path.join(root, file), "utf8"),
    file,
  );
}

function loadSeasonality(root) {
  const file = "db/seed/seasonality.csv";
  const [header, ...lines] = fs
    .readFileSync(path.join(root, file), "utf8")
    .trimEnd()
    .split(/\r?\n/);
  if (header !== '"slug","score"') throw new Error(`${file}: invalid header`);
  const scores = new Map();
  for (const [i, line] of lines.entries()) {
    const match = /^"([^",]+)",(-?\d(?:\.\d)?)$/.exec(line);
    if (!match || Math.abs(Number(match[2])) > 1 || scores.has(match[1])) {
      throw new Error(
        `${file}:${i + 2}: invalid or duplicate seasonality score`,
      );
    }
    scores.set(match[1], Number(match[2]));
  }
  return scores;
}

export function loadCatalog(root = repoRoot) {
  const legacy = loadRecipes(root);
  const cookbook = loadCookbookRecipes(root);
  const classifications = loadClassifications(root);
  const legacySlugs = new Set(legacy.map(({ slug }) => slug));
  const ingredients = new Set(classifications.map(({ name }) => name));
  for (const recipe of cookbook) {
    const label = cookbookPath(recipe.cookbook_book, recipe.slug);
    if (legacySlugs.has(recipe.slug)) {
      throw new Error(
        `${label}: slug ${recipe.slug} is already owned by the seed or recipe edits.`,
      );
    }
    const missing = [
      ...new Set(recipe.ingredients.map(({ name }) => name)),
    ].filter((name) => !ingredients.has(name));
    if (missing.length) {
      throw new Error(
        `${label}: missing ingredient classifications: ${missing.join(", ")}.`,
      );
    }
  }
  const recipes = [...legacy, ...cookbook];
  const scores = loadSeasonality(root);
  for (const recipe of recipes)
    recipe.seasonality = scores.get(recipe.slug) ?? 0;
  return { recipes, classifications };
}
