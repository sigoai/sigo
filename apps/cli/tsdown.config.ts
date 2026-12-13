import type { UserConfig } from "tsdown";

// Preserve lazy command modules for Node development.
const config: UserConfig = {
  entry: ["src/**/*.ts", "!src/**/*.test.ts", "!src/**/*.d.ts"],
  outDir: "dist",
  format: "esm",
  platform: "node",
  unbundle: true,
  dts: false,
  deps: { neverBundle: true },
  fixedExtension: false,
  clean: true,
};

export default config;
