import { blobBase, previewDir } from "./recipe-image-config.json";

export function imageSrc(r: { slug: string }): string {
  const base =
    process.env.NODE_ENV === "development" ? `/${previewDir}` : blobBase;
  return `${base}/${r.slug}.webp`;
}
