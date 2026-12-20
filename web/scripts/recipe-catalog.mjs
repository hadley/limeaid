import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

// Keep the source fields and PostgreSQL types together. IDs and created_at
// aren't catalog fields; Postgres assigns them only when inserting a recipe.
export const recipeColumns = {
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

function checkRecipeFields(value, label) {
  for (const field of Object.keys(value)) {
    if (!Object.hasOwn(recipeColumns, field)) {
      throw new Error(
        `${label}: unknown recipe field ${JSON.stringify(field)}.`,
      );
    }
  }
}

function validateRecipe(record, label) {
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
      record[field] == null || isInteger(record[field]),
      "a nonnegative 32-bit integer or null",
    );
  }
  const rating = record.community_rating;
  check(
    "community_rating",
    rating == null || (Number.isFinite(rating) && rating >= 0 && rating <= 5),
    "a number between 0 and 5 or null",
  );
  check(
    "proteins",
    !Object.hasOwn(record, "proteins") ||
      isArrayOf(record.proteins, isNonblank),
    "an array of protein names",
  );

  check("ingredients", Array.isArray(record.ingredients), "an array");
  for (const [i, ingredient] of record.ingredients.entries()) {
    const field = `ingredients[${i}]`;
    check(field, isObject(ingredient), "an object");
    const { name, quantity, unit, display } = ingredient;
    check(`${field}.name`, isNonblank(name), "nonblank text");
    check(
      `${field}.quantity`,
      quantity === null || (Number.isFinite(quantity) && quantity >= 0),
      "a nonnegative number or null",
    );
    check(`${field}.unit`, unit === null || isNonblank(unit), "text or null");
    check(`${field}.display`, isNonblank(display), "nonblank text");
  }

  check("instructions", Array.isArray(record.instructions), "an array");
  for (const [i, step] of record.instructions.entries()) {
    const field = `instructions[${i}]`;
    check(field, isObject(step), "an object");
    // The generated catalog has a legacy amounts-only step and blank amounts.
    check(`${field}.text`, isText(step.text), "text");
    check(
      `${field}.amounts`,
      step.amounts == null || isArrayOf(step.amounts, isText),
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
    checkRecipeFields(record, label);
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
      checkRecipeFields(edit, label);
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

export function loadCatalog(root = repoRoot) {
  return {
    recipes: loadRecipes(root),
    classifications: loadClassifications(root),
  };
}
