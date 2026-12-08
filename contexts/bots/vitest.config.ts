import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    name: "bots",
    expect: { poll: { timeout: 4_000 } },
    environment: "node",
    include: ["src/**/*.test.ts"],
    passWithNoTests: true,
  },
});
