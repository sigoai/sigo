import type { UserConfig } from "tsdown";

// Library build: emit per-file to dist; renderer module dist/core.js is dynamically imported by client.js, and consumer Vite splits it along with
// `#wasm` (wasm-bindgen glue and .wasm) into on-demand chunks.
// wasm is generated afterward into wasm/ by scripts/build.ts (tsdown's clean only cleans dist).
const config: UserConfig = {
  entry: ["src/**/*.ts", "!src/**/*.test.ts", "!src/testing/**", "!src/**/*.d.ts"],
  outDir: "dist",
  format: "esm",
  platform: "neutral",
  unbundle: true,
  dts: true,
  // Leave `#wasm` for consumers to resolve via package.json imports: glue's `new URL("..._bg.wasm", import.meta.url)` must sit alongside .wasm.
  deps: { neverBundle: [/^[^./]/] },
  fixedExtension: false,
  clean: true,
};

export default config;
