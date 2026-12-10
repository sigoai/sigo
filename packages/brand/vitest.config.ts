import { defineConfig } from "vitest/config";

// Mark geometry: dot counts, circle containment constraints, and color palette, pure Node.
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
    name: "brand",
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
