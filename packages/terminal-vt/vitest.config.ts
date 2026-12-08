import { defineConfig } from "vitest/config";

// Local terminal engine: Node loads the same wasm to test parsing, packed screen reads, scrollback, search, events, worker pool, and perf thresholds.
export default defineConfig({
  test: {
    name: "terminal-vt",
    environment: "node",
    include: ["src/**/*.test.ts", "scripts/**/*.test.ts"],
    testTimeout: 60_000,
  },
});
