import type { UserConfig } from "tsdown";

// Library build: mirror source directories into dist (preserving exports paths); Oxc isolatedDeclarations emits .d.ts.
// Externalize all dependencies and resolve them via exports at runtime.
const config: UserConfig = {
  entry: ["src/**/*.ts", "!src/**/*.test.ts", "!src/**/*.d.ts"],
  outDir: "dist",
  format: "esm",
  platform: "node",
  unbundle: true,
  dts: true,
  deps: { neverBundle: true },
  fixedExtension: false,
  clean: true,
};

export default config;
