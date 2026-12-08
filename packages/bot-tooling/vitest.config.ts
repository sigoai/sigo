import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    name: "bot-tooling",
    expect: { poll: { timeout: 4_000 } },
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
