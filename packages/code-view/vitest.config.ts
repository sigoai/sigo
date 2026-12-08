import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    name: "code-view",
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
