import { defineConfig } from "vitest/config";

// Pure logic for dev entrypoints: arguments, core selection and env scrubbing, instance registration, and source mapping.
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
    name: "dev",
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
