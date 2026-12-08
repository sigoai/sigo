import type { UserConfig } from "tsdown";

// Library build: unbundled file-by-file output to dist with `.d.ts` via isolatedDeclarations and external dependencies.
// `scripts/build.ts` places `dist/ghostty-vt.wasm` afterward (clean runs before that step).
const config: UserConfig = {
  entry: ["src/**/*.ts", "!src/**/*.test.ts"],
  outDir: "dist",
  format: "esm",
  platform: "neutral",
  unbundle: true,
  dts: true,
  deps: { neverBundle: true },
  fixedExtension: false,
  clean: true,
};

export default config;
