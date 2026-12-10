import type { UserConfig } from "tsdown";

// Build-time codegen CLI: compile TSX React Email templates to dist/ so `node tooling/email-templates/dist/generate.js`
// runs without a JSX loader while keeping React strictly inside tooling/.
const config: UserConfig = {
  entry: ["src/generate.ts"],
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
