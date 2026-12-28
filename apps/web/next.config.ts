import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The library ships TypeScript source; compile it with the app.
  transpilePackages: ["@manifest/sdk"],
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
