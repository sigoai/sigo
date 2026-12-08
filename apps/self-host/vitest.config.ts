import { defineConfig } from "vitest/config";

// Self-host bundle tests: pack the combined Worker and check its configuration against the official Workers.
export default defineConfig({
  test: {
    name: "self-host",
    environment: "node",
    include: ["test/**/*.test.ts"],
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
