import { defineConfig } from "vitest/config";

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
    name: "decision-protocol",
    expect: { poll: { timeout: 4_000 } },
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
