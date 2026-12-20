import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import sharp from "sharp";
import {
  previewCookbookImages,
  publishCookbookImages,
  verifyCookbookImages,
} from "./cookbook-images.mjs";
import imageConfig from "../src/lib/recipe-image-config.json" with { type: "json" };

const quiet = () => {};

async function fixture(t) {
  const root = await fs.mkdtemp(
    path.join(process.env.PA_SCRATCH_DIR ?? os.tmpdir(), "cookbook-images-"),
  );
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const artwork = path.join(root, "recipes/illustrations");
  await fs.mkdir(artwork, { recursive: true });
  return {
    artwork,
    recipesRoot: path.join(root, "recipes"),
    output: path.join(root, "public"),
    print: quiet,
  };
}

const image = () =>
  sharp({
    create: {
      width: 900,
      height: 450,
      channels: 3,
      background: "ivory",
    },
  });

test("preview transforms only separated sketches, strips metadata and is repeatable", async (t) => {
  const options = await fixture(t);
  const source = path.join(options.artwork, "pasta.jpeg");
  const original = await image()
    .jpeg()
    .withMetadata({ orientation: 6 })
    .toBuffer();
  assert.ok((await sharp(original).metadata()).exif);
  await fs.writeFile(source, original);
  await image().png().toFile(path.join(options.artwork, "pie.png"));
  await image().webp().toFile(path.join(options.artwork, "soup.webp"));
  await fs.writeFile(path.join(options.recipesRoot, "missing.jpeg"), original);
  const slugs = ["pasta", "pie", "soup", "missing"];

  assert.deepEqual(await previewCookbookImages(slugs, options), {
    prepared: 3,
    missing: ["missing"],
  });
  assert.deepEqual((await fs.readdir(options.output)).sort(), [
    "pasta.webp",
    "pie.webp",
    "soup.webp",
  ]);
  const preview = path.join(options.output, "pasta.webp");
  const { width, height, format, exif, icc, xmp } =
    await sharp(preview).metadata();
  assert.deepEqual(
    { width, height, format, exif, icc, xmp },
    {
      width: 300,
      height: 600,
      format: "webp",
      exif: undefined,
      icc: undefined,
      xmp: undefined,
    },
  );
  const { ino, mtimeMs } = await fs.stat(preview);
  await previewCookbookImages(slugs, options);
  assert.equal((await fs.stat(preview)).ino, ino);
  assert.equal((await fs.stat(preview)).mtimeMs, mtimeMs);
  assert.deepEqual(await fs.readFile(source), original);
});

test("preview rejects untrusted paths, ambiguous sketches and invalid image contents", async (t) => {
  const options = await fixture(t);
  const sketch = path.join(options.artwork, "pie.png");
  await image().png().toFile(sketch);
  await image().jpeg().toFile(path.join(options.artwork, "pie.jpeg"));
  await assert.rejects(
    previewCookbookImages(["../pie"], options),
    /Invalid cookbook slug/,
  );
  await assert.rejects(
    previewCookbookImages(["pie", "pie"], options),
    /Duplicate cookbook slug/,
  );
  await assert.rejects(
    previewCookbookImages(["pie"], options),
    /multiple sketches/,
  );
  await fs.writeFile(path.join(options.artwork, "soup.jpeg"), "not an image");
  await fs.rm(path.join(options.artwork, "pie.jpeg"));
  await assert.rejects(
    previewCookbookImages(["pie", "soup"], options),
    /soup\.jpeg/,
  );
  await assert.rejects(fs.stat(options.output), { code: "ENOENT" });
  await fs.symlink(sketch, path.join(options.artwork, "pasta.png"));
  await assert.rejects(
    previewCookbookImages(["pasta"], options),
    /expected a regular file/,
  );
});

function mockStore() {
  const files = new Map();
  const writes = [];
  return {
    files,
    writes,
    async fetchImage(url, { method }) {
      assert.equal(method, "HEAD");
      assert.ok(url.startsWith(`${imageConfig.blobBase}/`));
      const key = url.slice(imageConfig.blobBase.length + 1);
      if (!files.has(key)) return new Response(null, { status: 404 });
      return new Response(null, {
        headers: {
          "content-type": "image/webp",
          "content-length": String(files.get(key)),
        },
      });
    },
    async upload(key, bytes, options) {
      assert.deepEqual(options, {
        token: "fake-token",
        access: "public",
        contentType: "image/webp",
        addRandomSuffix: false,
        allowOverwrite: false,
      });
      assert.ok(!files.has(key));
      writes.push(key);
      files.set(key, bytes.length);
      return { url: `${imageConfig.blobBase}/${key}` };
    },
  };
}

test("publish preflights missing and unsafe local files before making any write", async (t) => {
  const options = await fixture(t);
  const store = mockStore();
  await image().jpeg().toFile(path.join(options.artwork, "pasta.jpeg"));
  await previewCookbookImages(["pasta"], options);
  const publish = { ...options, ...store, token: "fake-token" };
  await assert.rejects(
    publishCookbookImages(["pasta", "soup"], publish),
    /Missing prepared cookbook artwork: soup/,
  );
  await image()
    .resize(400)
    .withMetadata()
    .webp()
    .toFile(path.join(options.output, "soup.webp"));
  await assert.rejects(
    publishCookbookImages(["pasta", "soup"], publish),
    /expected a stripped WebP/,
  );
  assert.deepEqual(store.writes, []);
});

test("interrupted publish resumes by checking the public store and skips existing images", async (t) => {
  const options = await fixture(t);
  const store = mockStore();
  store.files.set("existing.webp", 100);
  for (const slug of ["pasta", "soup"])
    await image()
      .jpeg()
      .toFile(path.join(options.artwork, `${slug}.jpeg`));
  const slugs = ["existing", "pasta", "soup"];
  await previewCookbookImages(slugs, options);
  const publish = { ...options, ...store, token: "fake-token" };
  await assert.rejects(
    publishCookbookImages(slugs, {
      ...publish,
      async upload(...args) {
        await store.upload(...args);
        throw new Error("lost response after write");
      },
    }),
    /pasta\.webp: publish unconfirmed/,
  );
  assert.deepEqual(store.writes, ["pasta.webp"]);
  await assert.rejects(
    verifyCookbookImages(slugs, store),
    /Missing published cookbook artwork: soup/,
  );

  assert.deepEqual(await publishCookbookImages(slugs, publish), {
    uploaded: 1,
    skipped: 2,
  });
  assert.deepEqual(store.writes, ["pasta.webp", "soup.webp"]);
  await verifyCookbookImages(slugs, store);
  assert.deepEqual(
    await publishCookbookImages(slugs, {
      ...publish,
      token: "",
      output: "/not-needed",
    }),
    { uploaded: 0, skipped: 3 },
  );
});

test("publish fails if the newly uploaded file is not publicly available", async (t) => {
  const options = await fixture(t);
  const store = mockStore();
  await image().jpeg().toFile(path.join(options.artwork, "pasta.jpeg"));
  await previewCookbookImages(["pasta"], options);
  await assert.rejects(
    publishCookbookImages(["pasta"], {
      ...options,
      ...store,
      token: "fake-token",
      upload: async () => ({ url: `${imageConfig.blobBase}/pasta.webp` }),
    }),
    (error) => /public WebP size did not match/.test(error.cause.message),
  );
  await assert.rejects(
    verifyCookbookImages(["pasta"], {
      fetchImage: async () =>
        new Response(null, {
          headers: { "content-type": "image/png", "content-length": "10" },
        }),
    }),
    /expected a nonempty public WebP/,
  );
});
