import { defineConfig } from "vitest/config";

// Registry tests: unique keybindings, menu completeness, key matching, and accelerators (pure node).
export default defineConfig({
  test: {
    name: "keymap",
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
