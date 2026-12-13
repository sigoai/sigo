import { defineConfig } from "vitest/config";

// Host daemon in-process tests: go only through the startHostDaemon interface with a temp state directory and a core protocol stub (or a nonexistent socket), without connecting to Relay.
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
    name: "host-daemon",
    // expect.poll polls until the condition holds. Its default 1s cap acts as a shorter second wall clock under the 20s test timeout and flakes under load (SIGO-307);
    // keep the cap strictly as a hang guard inside the test timeout so it fails first with the latest reading.
    expect: { poll: { timeout: 15_000 } },
    environment: "node",
    include: ["test/**/*.test.ts"],
    testTimeout: 20_000,
  },
});
