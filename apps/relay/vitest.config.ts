import { defineConfig } from "vitest/config";

// Relay tests boot the Relay Worker alone on a fresh Miniflare D1 database migrated with apps/server/migrations.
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
    name: "relay",
    // expect.poll polls until the condition holds. Its default 1s cap acts as a shorter second wall clock under the 30s test timeout and flakes under load (SIGO-307);
    // keep the cap strictly as a hang guard inside the test timeout so it fails first with the latest reading.
    expect: { poll: { timeout: 25_000 } },
    environment: "node",
    globalSetup: ["../../tooling/check/worker-build-relay.mjs"],
    include: ["test/**/*.test.ts"],
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
