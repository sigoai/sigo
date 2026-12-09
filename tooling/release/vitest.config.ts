import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    name: "release",
    environment: "node",
    // CLI fixtures spawn Wrangler substitutes at the same subprocess boundary as a real release.
    testTimeout: 15_000,
    include: ["src/**/*.test.ts"],
  },
});
