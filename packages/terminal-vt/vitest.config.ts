import { defineConfig } from "vitest/config";

// Pure TypeScript terminal layout and flow projection unit tests.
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
    name: "terminal-vt",
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
