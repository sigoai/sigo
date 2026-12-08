import { defineConfig } from "vitest/config";

// Token gate: output consistency, contrast, semantic slot completeness, pure Node.
export default defineConfig({
  test: {
    name: "design-tokens",
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
