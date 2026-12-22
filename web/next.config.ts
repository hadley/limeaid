import type { NextConfig } from "next";

import { blobBase, previewDir } from "./src/lib/recipe-image-config.json";

const nextConfig: NextConfig = {
  async rewrites() {
    if (process.env.NODE_ENV !== "development") return [];
    // Serve local previews first, then published images.
    return {
      fallback: [
        { source: `/${previewDir}/:file`, destination: `${blobBase}/:file` },
      ],
    };
  },
};

export default nextConfig;
