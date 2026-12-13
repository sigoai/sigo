import { defineConfig } from "vitest/config";

// Command registry, Palette item model, matching, ranking, and Palette memory tests (pure node).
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
    name: "commands",
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
