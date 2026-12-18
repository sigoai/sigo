// Build wasm libghostty-vt to dist/ghostty-vt.wasm (SIGO-283, ADR-0028).
//
// Local builds first try the verified release artifact. CI, --source, and --update
// build from the pinned source with the checksum-verified Zig compiler.
//
// `--update`: write the current build input and artifact digests back to wasm.json.
// `--asset <dir>`: save an extra release artifact `<dir>/ghostty-vt.wasm` and print sha256 (used by release workflow).
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { prepareGhosttyZig, readGhosttyPin, sha256 } from "../../../tooling/ghostty/toolchain.ts";
import {
  fetchPrebuild,
  publish,
  readManifest,
  staleReason,
  verifyWasm,
  writeManifest,
} from "./artifact.ts";
import { buildInputsSha256, compileWasm, prepareSource } from "./toolchain.ts";

const packageRoot = fileURLToPath(new URL("..", import.meta.url));

const output = join(packageRoot, "dist", "ghostty-vt.wasm");
const inputsSha256 = buildInputsSha256();
const manifest = readManifest(packageRoot);
const update = process.argv.includes("--update");
const ci = process.env.CI !== undefined && process.env.CI !== "";
const preferPrebuilt = process.env.SIGO_TERMINAL_VT_PREBUILT === "1";
const buildFromSource = update || process.argv.includes("--source") || (ci && !preferPrebuilt);

if (!buildFromSource) {
  const base = process.env.SIGO_TERMINAL_VT_PREBUILD_BASE;
  const result = await fetchPrebuild(packageRoot, manifest, inputsSha256, base);
  if (result.kind !== "missing") {
    publish(result.bytes, output);
    console.error(`Using ${result.kind} wasm from ${manifest.release}: ${output}`);
    process.exit(0);
  }
  if (preferPrebuilt) throw new Error(`Could not obtain prebuilt Ghostty wasm: ${result.reason}`);
  console.error(`Could not obtain prebuilt Ghostty wasm: ${result.reason}. Building from source.`);
}

const zig = await prepareGhosttyZig(readGhosttyPin());
const bytes = compileWasm(zig, await prepareSource(inputsSha256));
const invalid = verifyWasm(bytes);
if (invalid) throw new Error(`Wasm artifact is invalid: ${invalid}`);
const digest = sha256(bytes);

if (update) {
  writeManifest(packageRoot, { ...manifest, buildInputsSha256: inputsSha256, sha256: digest });
  console.error(`Updated wasm.json: ${digest}`);
} else {
  const stale = staleReason(manifest, inputsSha256);
  const problem = stale
    ? `${stale}; run node scripts/build.ts --update after changing inputs`
    : digest !== manifest.sha256
      ? `The built wasm digest ${digest} does not match the recorded digest ${manifest.sha256}`
      : undefined;
  if (problem) {
    if (ci) throw new Error(problem);
    console.error(`Warning: ${problem}. Using the locally built wasm.`);
  }
}
publish(bytes, output);
console.error(
  `Built libghostty-vt wasm (${(bytes.byteLength / 1024).toFixed(0)} KiB, ${digest}): ${output}`,
);

const assetFlag = process.argv.indexOf("--asset");
if (assetFlag !== -1) {
  const asset = join(resolve(process.argv[assetFlag + 1] ?? "wasm-assets"), "ghostty-vt.wasm");
  publish(bytes, asset);
  console.log(`${digest}  ghostty-vt.wasm`);
}
