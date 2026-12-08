import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    name: "cloud-environments",
    expect: { poll: { timeout: 4_000 } },
    environment: "node",
    include: ["src/**/*.test.ts"],
    passWithNoTests: true,
  },
});
