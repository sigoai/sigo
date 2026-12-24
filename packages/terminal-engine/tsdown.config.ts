import type { UserConfig } from "tsdown";

// Unbundled file-by-file output. dist/ and src/ are both one level below the package root, so `../wasm/` resolves from either.
const config: UserConfig = {
  entry: ["src/**/*.ts", "!src/**/*.test.ts"],
  outDir: "dist",
  format: "esm",
  platform: "neutral",
  unbundle: true,
  dts: true,
  // wasm/ is generated later by `build:wasm`, so this build never opens it.
  deps: { neverBundle: [/^\.\.\/wasm\//, /^@sigo\//] },
  fixedExtension: false,
  clean: true,
};

export default config;
