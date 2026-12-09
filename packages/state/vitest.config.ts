import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { name: "state", environment: "node", include: ["src/**/*.test.ts"] },
});
