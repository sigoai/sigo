import { defineConfig } from "vitest/config";

// Pure release planning: environments, deploy order, Cloudflare status parsing, and version probes.
export default defineConfig({
  test: {
    name: "release",
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
