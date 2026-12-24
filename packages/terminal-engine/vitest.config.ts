import { defineConfig } from "vitest/config";

// Runs the built wasm in Node; `pnpm build:wasm` first (Turbo does it). Drawing needs a browser: tooling/tests/terminal-engine.spec.ts.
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
    name: "terminal-engine",
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
