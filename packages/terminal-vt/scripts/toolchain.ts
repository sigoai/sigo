// Toolchain for wasm libghostty-vt: pinned Ghostty source, local VT patches, and the Sigo wasm extension.
// Build-time only, never bundled into runtime. Pinned Ghostty source is cached in ~/.cache/sigo/ghostty/<commit>.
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
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  ghosttyBuildKey,
  ghosttyToolchainRoot,
  prepareGhosttySource,
  readGhosttyPin,
  sha256,
} from "../../../tooling/ghostty/toolchain.ts";

const packageRoot = fileURLToPath(new URL("..", import.meta.url));
const extensionPath = join(ghosttyToolchainRoot, "zig", "sigo_vt.zig");

/** Hook point in lib_vt.zig where the wasm extension is attached: right after the last wasm allocator export. */
const HOOK_AFTER =
  '            @export(&alloc.takeOpaque, .{ .name = "ghostty_wasm_take_opaque" });\n';
const HOOK = '            _ = @import("sigo_vt.zig");\n';

export function buildInputsSha256(): string {
  const pin = readGhosttyPin();
  const ghosttyInputs = ghosttyBuildKey(pin, "wasm");
  return sha256(Buffer.from(JSON.stringify([ghosttyInputs, sha256(readFileSync(extensionPath))])));
}

/**
 * Prepare build source under package target/: pinned commit, local VT patches, and wasm extension (copy zig/sigo_vt.zig and
 * import it from lib_vt.zig's wasm export block). The shared cache is read-only input.
 */
export async function prepareSource(id: string): Promise<string> {
  const root = join(packageRoot, "target", "ghostty-source");
  const output = join(root, id);
  const marker = ".sigo-wasm-inputs";
  if (existsSync(join(output, marker))) return output;

  mkdirSync(root, { recursive: true });
  const temporary = mkdtempSync(join(root, "stage-"));
  const staged = join(temporary, "source");
  try {
    await prepareGhosttySource(staged, readGhosttyPin(), "wasm");
    cpSync(extensionPath, join(staged, "src", "sigo_vt.zig"));
    const libVt = join(staged, "src", "lib_vt.zig");
    const text = readFileSync(libVt, "utf8");
    if (text.split(HOOK_AFTER).length !== 2)
      throw new Error("Could not locate the unique wasm allocator export in lib_vt.zig.");
    writeFileSync(libVt, text.replace(HOOK_AFTER, `${HOOK_AFTER}${HOOK}`));
    writeFileSync(join(staged, marker), `${id}\n`);
    try {
      renameSync(staged, output);
    } catch (error) {
      if (!existsSync(join(output, marker))) throw error;
    }
    return output;
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

/** Compile wasm (ReleaseSmall, wasm32-freestanding) and return the artifact bytes. */
export function compileWasm(zig: string, source: string): Uint8Array {
  const prefix = join(packageRoot, "target", "zig-out");
  const cacheDir = join(packageRoot, "target", "zig-cache");
  rmSync(prefix, { recursive: true, force: true });
  // Ghostty's source archive has no Git metadata; do not let its version probe see Sigo tags.
  // Serialize build steps with -j1 to avoid intermittent Zig parallel codegen/cache drift.
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_CEILING_DIRECTORIES: dirname(source) };
  delete env.ZIG_LOCAL_CACHE_DIR;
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
      "--cache-dir",
      cacheDir,
    ],
    {
      cwd: source,
      env,
      stdio: "inherit",
    },
  );
  return readFileSync(join(prefix, "bin", "ghostty-vt.wasm"));
}
