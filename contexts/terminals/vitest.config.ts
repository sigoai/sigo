import { defineConfig } from "vitest/config";

// Pure Node tests for the terminals context: wire contract (binary record codec) and React-free domain logic, colocated with source.
export default defineConfig({
  test: {
    name: "terminals",
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
