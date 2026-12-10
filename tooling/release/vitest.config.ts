import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    conditions: ["@sigo/source", "module", "browser", "development|production"],
  },
  ssr: {
    resolve: {
      conditions: ["@sigo/source", "module", "node", "development|production"],
      externalConditions: ["@sigo/source", "node", "module-sync"],
    },
  },
  test: {
    name: "release",
    environment: "node",
    // CLI fixtures spawn Wrangler substitutes at the same subprocess boundary as a real release.
    testTimeout: 15_000,
    include: ["src/**/*.test.ts"],
  },
});
