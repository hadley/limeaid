import fs from "node:fs";
import path from "node:path";
import { parseClassifications, repoRoot } from "./recipe-catalog.mjs";

const csvFile = "db/seed/ingredient-classifications.csv";
const validText = (value) =>
  typeof value === "string" &&
  value.length > 0 &&
  value === value.trim() &&
  !/[\x00-\x1f\x7f]/.test(value);

function checkRows(rows, label) {
  if (!Array.isArray(rows)) throw new Error(`${label} must be an array.`);
  const names = new Set();
  for (const row of rows) {
    if (!row || ![row.name, row.department, row.location].every(validText)) {
      throw new Error(
        `${label}: name, department and location must be nonblank single-line text without surrounding whitespace.`,
      );
    }
    if (names.has(row.name)) {
      throw new Error(`${label}: duplicate classification for ${row.name}.`);
    }
    names.add(row.name);
  }
}

function checkNames(names) {
  if (!Array.isArray(names) || !names.every(validText)) {
    throw new Error(
      "required names must be an array of nonblank single-line names without surrounding whitespace.",
    );
  }
  return [...new Set(names)];
}

// Suggestions are hints, not aliases: the adaptation must use the chosen name.
function suggestions(name, existing) {
  const words = (text) => new Set(text.toLowerCase().match(/[a-z0-9]+/g) ?? []);
  const wanted = words(name);
  return [...existing]
    .map((candidate) => {
      const candidateWords = words(candidate);
      const overlap = [...wanted].filter((word) =>
        candidateWords.has(word),
      ).length;
      return {
        candidate,
        score: overlap / (wanted.size + candidateWords.size - overlap),
      };
    })
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || a.candidate.localeCompare(b.candidate))
    .slice(0, 5)
    .map(({ candidate }) => candidate);
}

// Authoring review is advisory and does not modify recipes or the CSV.
export function reviewIngredients(recipes, classifications) {
  checkRows(classifications, "classifications");
  if (!Array.isArray(recipes)) throw new Error("recipes must be an array.");
  const names = [];
  for (const recipe of recipes) {
    if (!recipe || !Array.isArray(recipe.ingredients)) {
      throw new Error("each recipe must have an ingredients array.");
    }
    for (const ingredient of recipe.ingredients) names.push(ingredient?.name);
  }
  const requiredNames = checkNames(names);
  const existing = new Set(classifications.map(({ name }) => name));
  return {
    requiredNames,
    missing: requiredNames
      .filter((name) => !existing.has(name))
      .map((name) => ({ name, suggestions: suggestions(name, existing) })),
    departments: [
      ...new Set(classifications.map((row) => row.department)),
    ].sort(),
    locations: [...new Set(classifications.map((row) => row.location))].sort(),
  };
}

// Pure import gate. Approved rows must be explicitly supplied by the caller;
// an identical existing row is an idempotent no-op, never an overwrite.
export function validateApprovedAdditions({
  requiredNames,
  classifications,
  approved = [],
}) {
  const required = new Set(checkNames(requiredNames));
  checkRows(classifications, "classifications");
  checkRows(approved, "approved additions");
  const existing = new Map(classifications.map((row) => [row.name, row]));
  const departments = new Set(classifications.map((row) => row.department));
  const locations = new Set(classifications.map((row) => row.location));
  const additions = [];
  for (const row of approved) {
    if (!required.has(row.name))
      throw new Error(`Approved ingredient is not required: ${row.name}.`);
    if (!departments.has(row.department) || !locations.has(row.location)) {
      throw new Error(
        `Approved ingredient ${row.name} must use existing department and location categories.`,
      );
    }
    const previous = existing.get(row.name);
    if (previous) {
      if (
        previous.department !== row.department ||
        previous.location !== row.location
      ) {
        throw new Error(
          `Approved ingredient conflicts with existing classification: ${row.name}.`,
        );
      }
    } else {
      additions.push({
        name: row.name,
        department: row.department,
        location: row.location,
      });
      existing.set(row.name, row);
    }
  }
  const missing = [...required].filter((name) => !existing.has(name));
  if (missing.length)
    throw new Error(
      `Missing ingredient classifications: ${missing.join(", ")}.`,
    );
  return { additions, classifications: [...classifications, ...additions] };
}

function quoteCsv(value) {
  return `"${value.replaceAll('"', '""')}"`;
}

// Prepare the complete CSV in memory for a later import, preserving its bytes.
// This function deliberately never writes the CSV or approves any suggestions.
export function prepareIngredientClassifications({
  recipes,
  approved = [],
  root = repoRoot,
}) {
  const original = fs.readFileSync(path.join(root, csvFile), "utf8");
  const classifications = parseClassifications(original);
  const review = reviewIngredients(recipes, classifications);
  const result = validateApprovedAdditions({
    requiredNames: review.requiredNames,
    classifications,
    approved,
  });
  if (!result.additions.length) return { ...result, csv: original };
  const newline = original.includes("\r\n") ? "\r\n" : "\n";
  const separator = original.endsWith("\n") ? "" : newline;
  const added = result.additions
    .map(({ name, department, location }) =>
      [name, department, location].map(quoteCsv).join(","),
    )
    .join(newline);
  return { ...result, csv: `${original}${separator}${added}${newline}` };
}
