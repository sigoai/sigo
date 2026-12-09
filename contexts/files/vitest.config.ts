import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    setupFiles: ["../../tooling/state-test-setup.ts"],
    name: "files",
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
