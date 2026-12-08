import { defineConfig } from "vitest/config";

// The cache Worker runs from its Wrangler bundle (dist/, produced by `build`; pnpm check builds first) in Miniflare
// with a local R2 bucket and stand-in tokens.
export default defineConfig({
  test: {
    name: "turbo-cache",
    environment: "node",
    include: ["test/**/*.test.ts"],
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
