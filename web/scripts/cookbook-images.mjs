import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { put } from "@vercel/blob";
import imageConfig from "../src/lib/recipe-image-config.json" with { type: "json" };
import { loadCookbookRecipes, repoRoot } from "./recipe-catalog.mjs";

const previewRoot = path.join(repoRoot, "web/public", imageConfig.previewDir);
const sketchFormats = new Map([
  ["jpeg", "jpeg"],
  ["jpg", "jpeg"],
  ["png", "png"],
  ["webp", "webp"],
]);
const size = 600;
const fileName = (slug) => `${slug}.webp`;
const blobUrl = (slug) => `${imageConfig.blobBase}/${fileName(slug)}`;

function checkSlugs(slugs) {
  const unique = new Set();
  for (const slug of slugs) {
    if (typeof slug !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
      throw new Error(`Invalid cookbook slug: ${JSON.stringify(slug)}.`);
    }
    if (unique.has(slug)) throw new Error(`Duplicate cookbook slug: ${slug}.`);
    unique.add(slug);
  }
}

async function fileContents(file) {
  const stat = await fs.lstat(file).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!stat) return null;
  if (!stat.isFile()) throw new Error(`${file}: expected a regular file.`);
  return fs.readFile(file);
}

// Next already installs Sharp for image optimization. Only conversion or new
// uploads need it; checking published artwork does not load it.
async function imageConverter() {
  try {
    return (await import("sharp")).default;
  } catch (error) {
    throw new Error(
      "Cookbook conversion requires Next.js's optional sharp dependency.",
      {
        cause: error,
      },
    );
  }
}

async function savePreview(dir, filename, bytes) {
  const target = path.join(dir, filename);
  if ((await fileContents(target))?.equals(bytes)) return false;
  await fs.mkdir(dir, { recursive: true });
  const stage = await fs.mkdtemp(path.join(dir, ".preview-"));
  try {
    const file = path.join(stage, filename);
    await fs.writeFile(file, bytes);
    await fs.rename(file, target);
  } finally {
    await fs.rm(stage, { recursive: true, force: true });
  }
  return true;
}

export async function previewCookbookImages(
  slugs,
  {
    recipesRoot = path.join(repoRoot, "../recipes"),
    output = previewRoot,
    print = console.log,
  } = {},
) {
  checkSlugs(slugs);
  if (slugs.length && !(await fs.stat(recipesRoot)).isDirectory()) {
    throw new Error(`${recipesRoot}: expected a recipes directory.`);
  }
  const artwork = path.join(recipesRoot, "illustrations");
  const prepared = [];
  const missing = [];
  for (const slug of slugs) {
    const matches = [];
    for (const [extension, format] of sketchFormats) {
      const file = path.join(artwork, `${slug}.${extension}`);
      const bytes = await fileContents(file);
      if (bytes !== null) matches.push({ file, format, bytes });
    }
    if (!matches.length) {
      missing.push(slug);
      print(`${slug}: missing sketch in illustrations`);
      continue;
    }
    if (matches.length > 1)
      throw new Error(`${slug}: multiple sketches found; select one.`);
    const [{ file, format, bytes }] = matches;
    try {
      const sharp = await imageConverter();
      const image = sharp(bytes, { failOn: "warning" });
      const metadata = await image.metadata();
      if (metadata.format !== format || (metadata.pages ?? 1) !== 1) {
        throw new Error(`expected a still ${format} image`);
      }
      // Sharp does not keep EXIF, ICC, XMP or IPTC by default.
      prepared.push({
        slug,
        bytes: await image
          .autoOrient()
          .resize(size, size, { fit: "inside", withoutEnlargement: true })
          .webp({ quality: 82 })
          .toBuffer(),
      });
    } catch (error) {
      throw new Error(`${file}: ${error.message}`);
    }
  }
  for (const { slug, bytes } of prepared) {
    const filename = fileName(slug);
    const changed = await savePreview(output, filename, bytes);
    print(`${filename}: ${changed ? "prepared" : "unchanged"}`);
  }
  return { prepared: prepared.length, missing };
}

async function publicSize(slug, fetchImage) {
  const response = await fetchImage(blobUrl(slug), {
    method: "HEAD",
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  });
  if (response.status === 404) return null;
  if (response.status !== 200) {
    throw new Error(`${slug}: image HEAD returned HTTP ${response.status}.`);
  }
  const bytes = Number(response.headers.get("content-length"));
  const type = response.headers
    .get("content-type")
    ?.split(";", 1)[0]
    .trim()
    .toLowerCase();
  if (type !== "image/webp" || !Number.isSafeInteger(bytes) || bytes <= 0) {
    throw new Error(`${slug}: expected a nonempty public WebP.`);
  }
  return bytes;
}

// Production catalog sync can use this without the private recipes checkout,
// preview files, or BLOB_READ_WRITE_TOKEN. Any missing image blocks release.
export async function verifyCookbookImages(slugs, { fetchImage = fetch } = {}) {
  checkSlugs(slugs);
  const missing = [];
  for (const slug of slugs) {
    if ((await publicSize(slug, fetchImage)) === null) missing.push(slug);
  }
  if (missing.length) {
    throw new Error(
      `Missing published cookbook artwork: ${missing.join(", ")}.`,
    );
  }
}

export async function publishCookbookImages(
  slugs,
  {
    output = previewRoot,
    token = process.env.BLOB_READ_WRITE_TOKEN,
    fetchImage = fetch,
    upload = put,
    print = console.log,
  } = {},
) {
  checkSlugs(slugs);
  const pending = [];
  const missing = [];
  // Preflight the whole release before any write. Previously published files
  // don't need a local copy and are never overwritten.
  for (const slug of slugs) {
    if ((await publicSize(slug, fetchImage)) !== null) {
      print(`${fileName(slug)}: already published`);
      continue;
    }
    const file = path.join(output, fileName(slug));
    const bytes = await fileContents(file);
    if (bytes === null) {
      missing.push(slug);
      continue;
    }
    const sharp = await imageConverter();
    const image = sharp(bytes, { failOn: "warning" });
    const { format, width, height, pages, exif, icc, iptc, xmp } =
      await image.metadata();
    if (
      format !== "webp" ||
      width > size ||
      height > size ||
      (pages ?? 1) !== 1 ||
      exif ||
      icc ||
      iptc ||
      xmp
    ) {
      throw new Error(`${file}: expected a stripped WebP; run preview again.`);
    }
    await image.stats(); // Decode rather than trusting the header.
    pending.push({ slug, bytes });
  }
  if (missing.length)
    throw new Error(
      `Missing prepared cookbook artwork: ${missing.join(", ")}. Run preview first.`,
    );
  if (pending.length && !token)
    throw new Error("Set BLOB_READ_WRITE_TOKEN to publish cookbook artwork.");

  for (const { slug, bytes } of pending) {
    const file = fileName(slug);
    try {
      const { url } = await upload(file, bytes, {
        token,
        access: "public",
        contentType: "image/webp",
        addRandomSuffix: false,
        allowOverwrite: false,
      });
      if (url !== blobUrl(slug))
        throw new Error("upload returned an unexpected Blob store or path");
      if ((await publicSize(slug, fetchImage)) !== bytes.length) {
        throw new Error("public WebP size did not match the upload");
      }
    } catch (error) {
      throw new Error(
        `${file}: publish unconfirmed; rerun to check the public image and resume.`,
        { cause: error },
      );
    }
    print(`${file}: uploaded and verified`);
  }
  return { uploaded: pending.length, skipped: slugs.length - pending.length };
}

const usage = `Usage: node scripts/cookbook-images.mjs [preview|publish|verify] [--slug SLUG ...] [--recipes-root PATH]
Selects cookbook snapshots from Limeaid (all by default).
preview (default): convert reviewed illustrations files to web/public/${imageConfig.previewDir}/; offline.
publish: upload prepared WebPs to Vercel Blob; requires explicit release approval and BLOB_READ_WRITE_TOKEN.
verify: check published WebPs without uploading. --recipes-root applies only to preview.`;

async function main(args) {
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      slug: { type: "string", multiple: true },
      "recipes-root": { type: "string" },
      help: { type: "boolean" },
    },
  });
  if (values.help) return console.log(usage);
  const [command = "preview"] = positionals;
  if (
    positionals.length > 1 ||
    !["preview", "publish", "verify"].includes(command) ||
    (values["recipes-root"] !== undefined && command !== "preview")
  ) {
    throw new Error(usage);
  }
  const cookbook = new Set(
    loadCookbookRecipes().map((recipe) => recipe.slug),
  );
  const slugs = values.slug ?? [...cookbook].sort();
  checkSlugs(slugs);
  for (const slug of slugs) {
    if (!cookbook.has(slug))
      throw new Error(`${slug}: no imported cookbook snapshot.`);
  }
  if (command === "preview") {
    const { prepared, missing } = await previewCookbookImages(slugs, {
      recipesRoot: values["recipes-root"],
    });
    console.log(
      `${prepared} local preview(s), ${missing.length} missing sketch(es).`,
    );
  } else if (command === "publish") {
    const { uploaded, skipped } = await publishCookbookImages(slugs);
    console.log(
      `${uploaded} uploaded and verified, ${skipped} already published.`,
    );
  } else {
    await verifyCookbookImages(slugs);
    console.log(`${slugs.length} published cookbook image(s) verified.`);
  }
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
