import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
  prepareIngredientClassifications,
  reviewIngredients,
  validateApprovedAdditions,
} from "./ingredient-review.mjs";
import {
  mapCookbookRecipe,
  parseClassifications,
  repoRoot,
} from "./recipe-catalog.mjs";
import { databaseClient, inTransaction } from "./update-recipes.mjs";

const snapshotDir = "db/cookbook-recipes";
const classificationFile = "db/seed/ingredient-classifications.csv";
const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const artworkExtensions = ["jpeg", "jpg", "png", "webp"];
const stat = (file) => fs.lstatSync(file, { throwIfNoEntry: false });

export async function readCookbookOwners(
  slugs,
  root = repoRoot,
  makeClient = databaseClient,
) {
  if (!slugs.length) return [];
  // Use web/.env.local only; a preview must not accidentally use production.
  const client = makeClient(root);
  try {
    await client.connect();
    return await inTransaction(
      client,
      async () => {
        const {
          rows: [{ local }],
        } = await client.query("select inet_server_addr() is null as local");
        if (!local) throw new Error("Import requires a PostgreSQL socket.");
        const { rows } = await client.query(
          "select slug, cookbook_book from public.recipes where slug = any($1::text[])",
          [slugs],
        );
        return rows;
      },
      { readOnly: true },
    );
  } finally {
    await client.end();
  }
}

function requireDirectoryOrMissing(directory) {
  const entry = stat(directory);
  if (entry && !entry.isDirectory()) {
    throw new Error(`${directory} must be a directory, not a symlink or file.`);
  }
}

function checkDestinations(root, additions) {
  requireDirectoryOrMissing(path.join(root, snapshotDir));
  for (const { snapshot } of additions) {
    const destination = path.join(root, snapshot);
    requireDirectoryOrMissing(path.dirname(destination));
    if (stat(destination)) throw new Error(`${snapshot} already exists.`);
  }
}

function writeImport(root, additions, originalCsv, nextCsv, written) {
  if (!additions.length && originalCsv === nextCsv) return;
  const csv = path.join(root, classificationFile);
  const staging = path.join(root, "db/.cookbook-import.lock");
  try {
    fs.mkdirSync(staging);
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    throw new Error(`Another import is running (or left ${staging} behind).`);
  }
  try {
    checkDestinations(root, additions);
    if (fs.readFileSync(csv, "utf8") !== originalCsv) {
      throw new Error("Ingredient classifications changed; preview again.");
    }
    for (const { file, raw, snapshot, slug } of additions) {
      if (!fs.readFileSync(file).equals(raw)) {
        throw new Error(`${file} changed; preview again.`);
      }
      fs.writeFileSync(path.join(staging, `${slug}.json`), raw);
      fs.mkdirSync(path.dirname(path.join(root, snapshot)), {
        recursive: true,
      });
    }
    // Publish classifications first so that an interruption never leaves an
    // imported snapshot without them. Retrying takes only the remaining files.
    if (originalCsv !== nextCsv) {
      const stagedCsv = path.join(staging, path.basename(csv));
      fs.writeFileSync(stagedCsv, nextCsv, { mode: fs.statSync(csv).mode });
      fs.renameSync(stagedCsv, csv);
    }
    for (const { slug, snapshot } of additions) {
      // Atomic create, never overwrite an immutable snapshot.
      fs.linkSync(
        path.join(staging, `${slug}.json`),
        path.join(root, snapshot),
      );
      written.push(snapshot);
    }
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

export async function importCookbooks({
  root = repoRoot,
  recipesRoot = path.join(root, "..", "recipes"),
  inputs = [],
  approvedFile,
  apply = false,
  readOwners = readCookbookOwners,
  validate,
} = {}) {
  const report = {
    mode: apply ? "apply" : "dry-run",
    recipes: [],
    findings: [],
    classificationAdditions: [],
    missingArtwork: [],
    written: [],
  };
  const add = (file, code, message, severity = "error", pointer = "") =>
    report.findings.push({ file, code, message, severity, pointer });
  const records = [];
  try {
    recipesRoot = fs.realpathSync(recipesRoot);
    validate ??= (
      await import(
        pathToFileURL(path.join(recipesRoot, "validate-recipes.mjs"))
      )
    ).validateRecipes;
    const validation = await validate({
      recipesRoot,
      limeaidRoot: root,
      inputs,
    });
    report.recipes = validation.recipes;
    report.findings.push(...validation.findings);
    for (const entry of report.recipes) {
      if (!["new", "unchanged", "modified", "review"].includes(entry.status)) {
        continue;
      }
      const file = path.resolve(entry.file);
      const [book, filename, ...rest] = path
        .relative(recipesRoot, file)
        .split(path.sep);
      if (
        !book.trim() ||
        book.startsWith(".") ||
        book.includes("\\") ||
        !slugPattern.test(entry.slug ?? "") ||
        filename !== `${entry.slug}.json` ||
        rest.length
      ) {
        add(
          entry.file,
          "path",
          "Expected a <book>/<slug>.json adaptation inside the recipes checkout.",
        );
        entry.status = "invalid";
        continue;
      }
      const snapshot = path.join(snapshotDir, book, filename);
      Object.assign(entry, { book, snapshot });
      const record = { entry, file, snapshot, slug: entry.slug };
      if (entry.status !== "review") {
        try {
          const source =
            entry.status === "new" ? file : path.join(root, snapshot);
          record.raw = fs.readFileSync(source);
          record.recipe = mapCookbookRecipe(JSON.parse(record.raw), {
            book,
            slug: entry.slug,
            label: source,
          });
        } catch (error) {
          add(entry.file, "catalog-recipe", error.message);
          entry.status = "invalid";
          continue;
        }
      }
      records.push(record);
    }
  } catch (error) {
    add(recipesRoot, "validator", error.message);
  }

  if (records.length) {
    try {
      const rows = await readOwners(
        records.map(({ slug }) => slug),
        root,
      );
      const owners = new Map(rows.map((row) => [row.slug, row]));
      for (const { entry, slug } of records) {
        const owner = owners.get(slug);
        if (!owner) continue;
        const mismatch = owner.cookbook_book !== entry.book;
        if (mismatch || ["new", "review"].includes(entry.status)) {
          entry.status = "conflict";
          add(
            entry.file,
            "database-owner",
            mismatch
              ? `Database slug ${slug} belongs to ${owner.cookbook_book ?? "a non-cookbook recipe"}, not ${entry.book}.`
              : `Database slug ${slug} already belongs to ${entry.book}, but has no matching snapshot. Restore or review it explicitly.`,
            "error",
            "/slug",
          );
        }
      }
    } catch (error) {
      const hint =
        error.code === "42703" ? " Apply the local migrations first." : "";
      add(
        "local database",
        "database-ownership",
        `Could not check cookbook_book ownership: ${error.message}.${hint}`,
      );
    }
  }

  // Review only the versions that would be in the catalog after import. A
  // changed adaptation cannot introduce vocabulary until explicitly reviewed.
  const ingredientsFrom = [];
  const additions = [];
  for (const record of records) {
    const { entry, recipe, slug } = record;
    if (!["new", "unchanged", "modified"].includes(entry.status)) continue;
    ingredientsFrom.push(recipe);
    if (entry.status !== "new") continue;
    try {
      const artwork = artworkExtensions
        .map((ext) =>
          path.join(recipesRoot, "illustrations", `${slug}.${ext}`),
        )
        .find((file) => stat(file)?.isFile());
      if (!artwork) report.missingArtwork.push(slug);
      entry.artwork = artwork ?? null;
      additions.push(record);
    } catch (error) {
      add(entry.file, "read", error.message);
      entry.status = "invalid";
    }
  }

  let originalCsv;
  let nextCsv;
  if (ingredientsFrom.length || approvedFile) {
    try {
      const approved = approvedFile
        ? JSON.parse(fs.readFileSync(approvedFile, "utf8"))
        : [];
      if (!Array.isArray(approved))
        throw new Error("Expected an array of approved classifications.");
      originalCsv = fs.readFileSync(
        path.join(root, classificationFile),
        "utf8",
      );
      const classifications = parseClassifications(originalCsv);
      const review = reviewIngredients(ingredientsFrom, classifications);
      const approvedNames = new Set(approved.map((row) => row?.name));
      const missing = review.missing.filter(
        ({ name }) => !approvedNames.has(name),
      );
      const missingNames = new Set(missing.map(({ name }) => name));
      const { additions: approvedAdditions } = validateApprovedAdditions({
        requiredNames: review.requiredNames.filter(
          (name) => !missingNames.has(name),
        ),
        classifications,
        approved,
      });
      const newNames = new Set(
        additions.flatMap(({ recipe }) =>
          recipe.ingredients.map(({ name }) => name),
        ),
      );
      report.classificationAdditions = approvedAdditions.filter(({ name }) =>
        newNames.has(name),
      );
      for (const { name } of approvedAdditions) {
        if (!newNames.has(name))
          throw new Error(
            `Approved ingredient is not needed by a new recipe: ${name}.`,
          );
      }
      for (const { name, suggestions } of missing) {
        add(
          classificationFile,
          "missing-classification",
          `Missing department and location for ${name}.${suggestions.length ? ` Check existing names: ${suggestions.join(", ")}.` : ""}`,
        );
      }
      if (!missing.length) {
        nextCsv = prepareIngredientClassifications({
          recipes: ingredientsFrom,
          approved,
          root,
        }).csv;
      }
    } catch (error) {
      add(approvedFile ?? classificationFile, "classifications", error.message);
    }
  }

  if (additions.length) {
    try {
      checkDestinations(root, additions);
    } catch (error) {
      add(snapshotDir, "snapshot-destination", error.message);
    }
  }
  const hasErrors = () =>
    report.findings.some(({ severity }) => severity === "error");
  if (apply && !hasErrors()) {
    try {
      writeImport(root, additions, originalCsv, nextCsv, report.written);
    } catch (error) {
      add(snapshotDir, "write", error.message);
    }
  }
  report.errors = report.findings.filter(
    ({ severity }) => severity === "error",
  ).length;
  report.warnings = report.findings.length - report.errors;
  return report;
}

const usage = `Usage: node scripts/import-cookbooks.mjs [--dry-run | --apply] [--json]
       [--recipes-root PATH] [--approved-classifications FILE] [FILE|DIRECTORY ...]

Dry-run is the default. With no inputs, check the whole sibling recipes checkout.
Use a migrated local PostgreSQL socket database for ownership checks.
The approval file is a JSON array of {name, department, location} objects.
Apply stages new snapshots and approved CSV rows only. No database rows or artwork are written.`;

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: "boolean", short: "h" },
      "dry-run": { type: "boolean" },
      apply: { type: "boolean" },
      json: { type: "boolean" },
      "recipes-root": { type: "string" },
      "approved-classifications": { type: "string" },
    },
  });
  if (values.help) {
    console.log(usage);
    return;
  }
  if (values.apply && values["dry-run"])
    throw new Error("Choose either --apply or --dry-run.");
  const report = await importCookbooks({
    recipesRoot: values["recipes-root"],
    approvedFile: values["approved-classifications"],
    inputs: positionals,
    apply: values.apply,
  });
  if (values.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(
      report.mode === "apply"
        ? "Cookbook import:"
        : "Cookbook import preview (no writes):",
    );
    for (const { file, status } of report.recipes) {
      const skip = ["unchanged", "modified", "review"].includes(status);
      console.log(`${status}: ${file}${skip ? " (skip)" : ""}`);
    }
    for (const {
      name,
      department,
      location,
    } of report.classificationAdditions) {
      console.log(
        `Classification addition: ${name} → ${department} / ${location}`,
      );
    }
    for (const slug of report.missingArtwork)
      console.log(`Missing artwork: ${slug}`);
    for (const {
      file,
      pointer,
      severity,
      message,
      suggestion,
    } of report.findings) {
      console.log(
        `${file}#${pointer}: ${severity}: ${message}${suggestion ? ` ${suggestion}` : ""}`,
      );
    }
    console.log(
      `${report.written.length} snapshot(s) written; ${report.errors} error(s), ${report.warnings} warning(s).`,
    );
  }
  if (report.errors) process.exitCode = 1;
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
