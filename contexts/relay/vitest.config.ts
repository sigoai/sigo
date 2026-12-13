import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    conditions: ["@sigo/source", "module", "browser", "development|production"],
  },
  test: {
    name: "relay-carrier",
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
