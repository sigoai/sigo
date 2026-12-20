import { resolve } from "node:path";

import { defineConfig } from "vitest/config";

/**
 * Public API tests for mobile UI components. `test-renderer` renders stub RN host types; each test
 * lists the host components it uses via `vi.mock("react-native")`, matching Berth's test style.
 * This config only handles module-level concerns shared across all UI tests: NativeWind's `vars()`,
 * React 19.3 hooks, and TrueSheet / pager-view which require native modules at import time.
 */
export default defineConfig({
  resolve: {
    conditions: ["@sigo/source", "module", "browser", "development|production"],
    alias: {
      nativewind: resolve(import.meta.dirname, "src/test/nativewind.ts"),
      "@lodev09/react-native-true-sheet": resolve(import.meta.dirname, "src/test/trueSheetFake.ts"),
      "react-native-pager-view": resolve(import.meta.dirname, "src/test/pagerViewFake.tsx"),
    },
  },
  ssr: {
    // Keep the Account cookie adapter real while routing its Expo dependencies through the test mocks.
    noExternal: ["@better-auth/expo"],
    resolve: {
      conditions: ["@sigo/source", "module", "node", "development|production"],
      externalConditions: ["@sigo/source", "node", "module-sync"],
    },
  },
  test: {
    name: "mobile",
    // Test timeout acts strictly as a hang guard (SIGO-307): component and projection tests never assert wall-clock bounds,
    // and parallel quality gates contend for CPU; match the 15s timeout used by web and browser projects, with UNTIL caps inside it.
    testTimeout: 15_000,
    environment: "node",
    setupFiles: ["../../tooling/state-test-setup.ts", "./src/test/setup.ts"],
    include: ["src/**/*.test.{ts,tsx}", "scripts/**/*.test.mjs"],
    passWithNoTests: false,
  },
});
