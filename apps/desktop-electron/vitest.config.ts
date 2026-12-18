import { defineConfig } from "vitest/config";

// Pure logic in the desktop main process without Electron dependencies (Electron wiring itself is
// out of unit test scope).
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
    name: "desktop-electron",
    // expect.poll polls until the condition holds. Its default 1s cap acts as a shorter second wall clock under the default 5s test timeout and flakes under load (SIGO-307);
    // keep the cap strictly as a hang guard inside the test timeout so it fails first with the latest reading.
    expect: { poll: { timeout: 4_000 } },
    environment: "node",
    include: ["test/**/*.test.ts"],
  },
});
