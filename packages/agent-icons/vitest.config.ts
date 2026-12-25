import { defineConfig } from "vitest/config";

// Agent lookup by id and alias, pure Node.
export default defineConfig({
  resolve: {
    conditions: ["@sigo/source", "module", "browser", "development|production"],
  },
  ssr: {
    resolve: {
      conditions: ["@sigo/source", "module", "node", "development|production"],
      externalConditions: ["@sigo/source", "node", "module-sync"],
    },
  },
  test: {
    name: "agent-icons",
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
