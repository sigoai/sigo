import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  resolve: {
    conditions: ["@sigo/source", "module", "browser", "development|production"],
    dedupe: ["react", "react-dom", "@tanstack/react-query", "@tanstack/react-db"],
  },
  ssr: {
    resolve: {
      conditions: ["@sigo/source", "module", "node", "development|production"],
      externalConditions: ["@sigo/source", "node", "module-sync"],
    },
  },
  test: {
    name: "web",
    server: {
      deps: {
        inline: ["@tanstack/react-db"],
      },
    },
    // Test timeout acts strictly as a hang guard (SIGO-307): component tests never assert wall-clock bounds,
    // spending 0.1-0.5s on jsdom rendering and user-event CPU work; when parallel quality gates oversubscribe CPU cores,
    // individual tests can be starved past the 5s default (menu.test "trigger opens menu" measured 137ms, timed out under load). Match the browser project's 15s.
    testTimeout: 15_000,
    // expect.poll polls until the condition holds. Its default 1s cap acts as a shorter second wall clock under the test timeout and flakes under load;
    // keep the cap strictly as a hang guard inside the test timeout so it fails first with the latest reading.
    expect: { poll: { timeout: 12_000 } },
    environment: "jsdom",
    setupFiles: ["../../tooling/state-test-setup.ts", "./src/ui/testing/setup-if-dom.ts"],
    include: ["src/**/*.test.{ts,tsx}"],
  },
});
