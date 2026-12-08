import { defineConfig } from "vitest/config";

// Pure logic for dev entrypoints: arguments, core selection and env scrubbing, instance registration, and source mapping.
export default defineConfig({
  test: {
    name: "dev",
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
