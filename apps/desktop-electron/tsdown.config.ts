import { defineConfig } from "tsdown";

// The main process is ESM; sandbox preload only supports CommonJS and outputs preload.cjs separately.
// Desktop does not publish exports or emit .d.ts files.
const shared = {
  outDir: "dist",
  platform: "node",
  unbundle: true,
  dts: false,
  deps: { neverBundle: true },
  fixedExtension: false,
  // Official Service origin baked into released packages.
  define: {
    __SIGO_OFFICIAL_SERVICE__: JSON.stringify(process.env["VITE_SIGO_OFFICIAL_SERVICE"] ?? ""),
  },
} as const;

export default defineConfig([
  {
    ...shared,
    entry: ["src/main.ts"],
    format: "esm",
    clean: true,
  },
  { ...shared, entry: ["src/preload.cts"], format: "cjs", clean: false },
]);
