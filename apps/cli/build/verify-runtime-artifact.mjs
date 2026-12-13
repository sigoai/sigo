import { readFile } from "node:fs/promises";

import { verifyBundledRuntimeRelease } from "../src/runtime-update.ts";

const [version, manifest, executable, ...extra] = process.argv.slice(2);
const key = process.env.SIGO_RUNTIME_PUBLIC_KEY;
if (!version || !manifest || !executable || !key || extra.length)
  throw new Error("Set SIGO_RUNTIME_PUBLIC_KEY and pass VERSION MANIFEST EXECUTABLE.");

await verifyBundledRuntimeRelease(
  executable,
  JSON.parse(await readFile(manifest, "utf8")),
  key,
  version,
);
