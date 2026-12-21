import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { loadClassifications } from "./recipe-catalog.mjs";
import {
  prepareIngredientClassifications,
  reviewIngredients,
  validateApprovedAdditions,
} from "./ingredient-review.mjs";

const classifications = [
  { name: "lime", department: "Produce", location: "Fridge" },
  { name: "black beans", department: "Pantry", location: "Cupboard" },
];
const recipes = [
  { ingredients: [{ name: "lime" }, { name: 'black beans, "canned"' }] },
  { ingredients: [{ name: 'black beans, "canned"' }] },
];
const approved = {
  name: 'black beans, "canned"',
  department: "Pantry",
  location: "Cupboard",
};

test("review deduplicates ingredients, suggests canonical names, and lists existing categories", () => {
  const review = reviewIngredients(recipes, classifications);
  assert.deepEqual(review.requiredNames, ["lime", approved.name]);
  assert.deepEqual(review.missing, [
    { name: approved.name, suggestions: ["black beans"] },
  ]);
  assert.deepEqual(review.departments, ["Pantry", "Produce"]);
  assert.deepEqual(review.locations, ["Cupboard", "Fridge"]);
  assert.deepEqual(classifications.length, 2);
});

test("the pure gate blocks missing, unexpected, conflicting, malformed, or unapproved categories", () => {
  const requiredNames = ["lime", approved.name, approved.name];
  const validate = (rows, names = requiredNames) =>
    validateApprovedAdditions({
      requiredNames: names,
      classifications,
      approved: rows,
    });
  assert.throws(
    () => validate([]),
    /Missing ingredient classifications: black beans/,
  );
  assert.throws(
    () => validate([{ ...approved, name: "other" }]),
    /not required/,
  );
  assert.throws(
    () => validate([{ ...approved, department: "Other" }]),
    /existing department and location/,
  );
  assert.throws(
    () => validate([{ ...approved, location: "Other" }]),
    /existing department and location/,
  );
  assert.throws(
    () => validate([{ ...approved, location: "" }]),
    /must be nonblank/,
  );
  assert.throws(
    () => validate([{ ...approved, name: "bad\nname" }]),
    /single-line/,
  );
  assert.throws(
    () => validate([approved, approved]),
    /duplicate classification/,
  );
  assert.throws(
    () =>
      validate([{ name: "lime", department: "Pantry", location: "Cupboard" }]),
    /conflicts/,
  );
  assert.throws(() => validate([], ["lime", " "]), /required names/);
  const result = validate([approved]);
  assert.deepEqual(result, {
    additions: [approved],
    classifications: [...classifications, approved],
  });
  assert.deepEqual(classifications, [
    { name: "lime", department: "Produce", location: "Fridge" },
    { name: "black beans", department: "Pantry", location: "Cupboard" },
  ]);
  assert.deepEqual(
    validate(
      [{ name: "lime", department: "Produce", location: "Fridge" }],
      ["lime"],
    ).additions,
    [],
  );
});

test("preparation preserves the CSV, appends one escaped row, and never writes", (t) => {
  const root = fs.mkdtempSync(
    path.join(process.env.PA_SCRATCH_DIR ?? os.tmpdir(), "ingredient-review-"),
  );
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, "db/seed");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "ingredient-classifications.csv");
  const original =
    '"name","department","location"\r\n"lime",Produce,Fridge\r\n"black beans",Pantry,Cupboard';
  fs.writeFileSync(file, original);

  assert.throws(
    () => prepareIngredientClassifications({ root, recipes }),
    /Missing ingredient classifications/,
  );
  assert.equal(fs.readFileSync(file, "utf8"), original);
  const result = prepareIngredientClassifications({
    root,
    recipes,
    approved: [approved],
  });
  assert.equal(
    result.csv,
    `${original}\r\n"black beans, ""canned""","Pantry","Cupboard"\r\n`,
  );
  assert.equal(fs.readFileSync(file, "utf8"), original);
  // Parse the prepared CSV with the same reader used by seed and sync.
  fs.writeFileSync(file, result.csv);
  assert.deepEqual(loadClassifications(root), [...classifications, approved]);
  const repeated = prepareIngredientClassifications({
    root,
    recipes,
    approved: [approved],
  });
  assert.deepEqual(repeated.additions, []);
  assert.equal(repeated.csv, result.csv);
});
