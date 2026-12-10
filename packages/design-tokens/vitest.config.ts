import { defineConfig } from "vitest/config";

// Token gate: output consistency, contrast, semantic slot completeness, pure Node.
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
    name: "design-tokens",
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
