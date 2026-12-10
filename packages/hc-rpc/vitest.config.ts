import { defineConfig } from "vitest/config";

// Protocol-layer unit tests: long-lived framed RPC session multiplexing, per-call timeout & cancellation, late-reply drop, notification dispatch, and close cleanup (pure node).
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
    name: "hc-rpc",
    // expect.poll polls until the condition holds. Its default 1s cap acts as a shorter second wall clock under the 10s test timeout and flakes under load (SIGO-307);
    // keep the cap strictly as a hang guard inside the test timeout so it fails first with the latest reading.
    expect: { poll: { timeout: 8_000 } },
    environment: "node",
    include: ["src/**/*.test.ts"],
    testTimeout: 10_000,
  },
});
