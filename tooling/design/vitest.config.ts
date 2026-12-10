import { defineConfig } from "vitest/config";

// Checks for design:check: assert pass/fail using mock design boards and mock manifests in a temporary directory.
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
    name: "design-harness",
    environment: "node",
    include: ["src/**/*.test.ts"],
    // Many tests drive the design CLI through child processes; under a parallel `pnpm check` they exceed 5s.
    testTimeout: 30_000,
  },
});
