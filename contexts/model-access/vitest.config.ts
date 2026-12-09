import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    setupFiles: ["../../tooling/state-test-setup.ts"],
    name: "model-access",
    expect: { poll: { timeout: 4_000 } },
    environment: "node",
    include: ["src/**/*.test.ts"],
    passWithNoTests: true,
  },
});
