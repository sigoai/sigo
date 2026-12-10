import { defineConfig } from "vitest/config";

// Local terminal engine: Node loads the same wasm to test parsing, packed screen reads, scrollback, search, events, worker pool, and perf thresholds.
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
    include: ["src/**/*.test.ts", "scripts/**/*.test.ts"],
    testTimeout: 60_000,
  },
});
