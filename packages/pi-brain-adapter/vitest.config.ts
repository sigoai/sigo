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
    name: "pi-brain-adapter",
    expect: { poll: { timeout: 8_000 } },
    environment: "node",
    include: ["src/**/*.test.ts"],
    testTimeout: 20_000,
  },
});
