import { defineConfig } from "vitest/config";

// Mark geometry: dot counts, circle containment constraints, and color palette, pure Node.
export default defineConfig({
  test: {
    name: "brand",
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
