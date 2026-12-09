import { resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

import { build } from "tsdown";

// Emit declarations at the regular export paths. Keep the JS and Wasm from any prior build.
const packageConfig = pathToFileURL(resolve(process.cwd(), "tsdown.config.ts"));
const { default: config } = await import(packageConfig.href);
await build({
  ...config,
  config: false,
  clean: ["dist/**/*.d.ts"],
  dts: { dtsOnly: true },
});
