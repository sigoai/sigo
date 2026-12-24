// Browser build of libghostty-vt: the pinned Ghostty source, the `wasm` patches, and zig/sigo_vt.zig.
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import {
  ghosttyBuildKey,
  ghosttyCacheRoot,
  ghosttyToolchainRoot,
  prepareGhosttySource,
  prepareGhosttyZig,
  readGhosttyPin,
  sha256,
} from "./toolchain.ts";

/** Hook in lib_vt.zig right after the last wasm allocator export: imports the Sigo extension. */
const HOOK_AFTER =
  '            @export(&alloc.takeOpaque, .{ .name = "ghostty_wasm_take_opaque" });\n';
const HOOK = '            _ = @import("sigo_vt.zig");\n';

/** Build `ghostty-vt.wasm`, or reuse the cached build of the same inputs, and return its path. */
export async function buildWasmLibVt(): Promise<string> {
  const pin = readGhosttyPin();
  const extension = readFileSync(join(ghosttyToolchainRoot, "zig", "sigo_vt.zig"));
  const recipe = readFileSync(join(ghosttyToolchainRoot, "wasm.ts"));
  const inputs = [ghosttyBuildKey(pin, "wasm"), sha256(extension), sha256(recipe)];
  const key = sha256(Buffer.from(JSON.stringify(inputs)));
  const output = join(ghosttyCacheRoot(), "ghostty-wasm", key, "ghostty-vt.wasm");
  if (existsSync(output)) return output;

  const zig = await prepareGhosttyZig(pin);
  const workspace = mkdtempSync(join(tmpdir(), "sigo-ghostty-wasm-"));
  try {
    const source = join(workspace, "ghostty");
    await prepareGhosttySource(source, pin, "wasm");
    writeFileSync(join(source, "src", "sigo_vt.zig"), extension);
    const libVt = join(source, "src", "lib_vt.zig");
    const text = readFileSync(libVt, "utf8");
    if (text.split(HOOK_AFTER).length !== 2)
      throw new Error("Could not find the wasm allocator export in lib_vt.zig.");
    writeFileSync(libVt, text.replace(HOOK_AFTER, `${HOOK_AFTER}${HOOK}`));

    console.error("Building libghostty-vt for the browser...");
    const prefix = join(workspace, "zig-out");
    const env: NodeJS.ProcessEnv = { ...process.env, GIT_CEILING_DIRECTORIES: workspace };
    delete env.ZIG_LOCAL_CACHE_DIR;
    // -j1 keeps the output reproducible: parallel codegen reorders functions.
    execFileSync(
      zig,
      [
        "build",
        "-Demit-lib-vt",
        "-Dtarget=wasm32-freestanding",
        "-Doptimize=ReleaseSmall",
        "-j1",
        "--prefix",
        prefix,
      ],
      { cwd: source, env, stdio: ["ignore", "inherit", "inherit"] },
    );

    // Stage next to the destination so the rename is atomic for concurrent builds.
    mkdirSync(dirname(output), { recursive: true });
    const staging = mkdtempSync(join(dirname(output), ".stage-"));
    try {
      cpSync(join(prefix, "bin", "ghostty-vt.wasm"), join(staging, "ghostty-vt.wasm"));
      renameSync(join(staging, "ghostty-vt.wasm"), output);
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
    return output;
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
}
