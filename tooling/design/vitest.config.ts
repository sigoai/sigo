import { defineConfig } from "vitest/config";

// Checks for design:check: assert pass/fail using mock design boards and mock manifests in a temporary directory.
export default defineConfig({
  test: {
    name: "design-harness",
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
