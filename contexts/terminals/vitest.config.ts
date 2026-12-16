import { defineConfig } from "vitest/config";

// Pure Node tests for the terminals context: wire contract (binary record codec) and React-free domain logic, colocated with source.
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
    setupFiles: ["../../tooling/state-test-setup.ts"],
    name: "terminals",
    environment: "node",
    include: ["src/**/*.test.ts", "test/**/*.test.ts"],
  },
});
