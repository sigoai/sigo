import { defineConfig } from "vitest/config";

// Registry tests: unique keybindings, menu completeness, key matching, and accelerators (pure node).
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
    name: "keymap",
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
