import { resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

import { build } from "tsdown";

// Reuse the runtime build's entrypoints and declaration emission in a separate directory.
const packageConfig = pathToFileURL(resolve(process.cwd(), "tsdown.config.ts"));
const { default: config } = await import(packageConfig.href);
await build({
  ...config,
  config: false,
  dts: { dtsOnly: true },
  outDir: ".static-exports",
});
