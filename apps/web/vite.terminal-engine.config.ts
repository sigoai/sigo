import { defineConfig } from "vite";

// Test page of the Web terminal engine (SIGO-1273): draws fixed content without a computer. Like the
// Gallery it is a separate entry, so production dist never contains it. Needs `pnpm build:wasm`.
// tooling/tests/terminal-engine.spec.ts builds and serves it.
export default defineConfig({
  worker: { format: "es" },
  build: {
    outDir: "node_modules/.cache/sigo-terminal-engine",
    emptyOutDir: true,
    rolldownOptions: { input: "terminal-engine.html" },
  },
});
