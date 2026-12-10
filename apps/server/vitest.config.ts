import { defineConfig } from "vitest/config";

// Service integration tests boot the official API and Relay Workers together, apply committed migrations in order on a fresh Miniflare D1 database and run real SQL.
// Each case boots Miniflare, so the default 5s timeout can flake under load; raise it uniformly so failures reflect actual code issues.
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
    name: "server",
    // expect.poll polls until the condition holds. Its default 1s cap acts as a shorter second wall clock under the 30s test timeout and flakes under load (SIGO-307);
    // keep the cap strictly as a hang guard inside the test timeout so it fails first with the latest reading.
    expect: { poll: { timeout: 25_000 } },
    environment: "node",
    globalSetup: ["../../tooling/check/worker-build-server.mjs"],
    include: ["test/**/*.test.ts"],
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
