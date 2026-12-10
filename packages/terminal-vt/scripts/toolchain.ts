// Toolchain for wasm libghostty-vt: pinned Ghostty source, local VT patches, Sigo wasm extension, and Zig 0.16.
// Build-time only, never bundled into runtime. Pinned Ghostty source is cached in ~/.cache/sigo/ghostty/<commit>.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  constants,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Package root (`packages/terminal-vt`). */
export const packageRoot: string = fileURLToPath(new URL("..", import.meta.url));
export const searchPatchPath: string = join(
  packageRoot,
  "../../patches/ghostty-search-case-sensitive.patch",
);
/** Keeps kitty graphics in the freestanding (wasm) build (SIGO-304, ADR-0028). */
export const kittyPatchPath: string = join(
  packageRoot,
  "../../patches/ghostty-wasm-kitty-graphics.patch",
);
const cwdPatchPath = join(packageRoot, "../../patches/ghostty-wasm-output-cwd.patch");
export const extensionPath: string = join(packageRoot, "zig", "sigo_vt.zig");

/** Hook point in lib_vt.zig where the wasm extension is attached: right after the last wasm allocator export. */
const HOOK_AFTER =
  '            @export(&alloc.takeOpaque, .{ .name = "ghostty_wasm_take_opaque" });\n';
const HOOK = '            _ = @import("sigo_vt.zig");\n';

export interface GhosttyPin {
  readonly commit: string;
  readonly sha256: string;
  readonly searchExtensionSha256: string;
  readonly kittyExtensionSha256: string;
  readonly outputCwdExtensionSha256: string;
  readonly zig: string;
}

/** `ghostty.json`: Ghostty commit pinned in sync with herdr-core, source tarball checksum, patch digests, and required Zig version. */
export function readPin(): GhosttyPin {
  const pin: unknown = JSON.parse(readFileSync(join(packageRoot, "ghostty.json"), "utf8"));
  if (
    typeof pin !== "object" ||
    pin === null ||
    !("commit" in pin && typeof pin.commit === "string" && /^[0-9a-f]{40}$/.test(pin.commit)) ||
    !("sha256" in pin && typeof pin.sha256 === "string" && /^[0-9a-f]{64}$/.test(pin.sha256)) ||
    !(
      "searchExtensionSha256" in pin &&
      typeof pin.searchExtensionSha256 === "string" &&
      /^[0-9a-f]{64}$/.test(pin.searchExtensionSha256)
    ) ||
    !(
      "kittyExtensionSha256" in pin &&
      typeof pin.kittyExtensionSha256 === "string" &&
      /^[0-9a-f]{64}$/.test(pin.kittyExtensionSha256)
    ) ||
    !(
      "outputCwdExtensionSha256" in pin &&
      typeof pin.outputCwdExtensionSha256 === "string" &&
      /^[0-9a-f]{64}$/.test(pin.outputCwdExtensionSha256)
    ) ||
    !("zig" in pin && typeof pin.zig === "string")
  )
    throw new Error(
      "ghostty.json requires a commit, source and patch SHA-256 digests, and a Zig version.",
    );
  return {
    commit: pin.commit,
    sha256: pin.sha256,
    searchExtensionSha256: pin.searchExtensionSha256,
    kittyExtensionSha256: pin.kittyExtensionSha256,
    outputCwdExtensionSha256: pin.outputCwdExtensionSha256,
    zig: pin.zig,
  };
}

export function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Identity of build inputs: pinned commit, patch digests, and wasm extension digest. Artifacts recorded in wasm.json must match. */
export interface BuildInputs {
  readonly ghosttyCommit: string;
  readonly searchExtensionSha256: string;
  readonly kittyExtensionSha256: string;
  readonly outputCwdExtensionSha256: string;
  readonly wasmExtensionSha256: string;
}

export function buildInputs(): BuildInputs {
  const pin = readPin();
  const search = sha256(readFileSync(searchPatchPath));
  if (search !== pin.searchExtensionSha256)
    throw new Error("Ghostty 搜索补丁 SHA-256 与 ghostty.json 的锁定值不符。");
  const kitty = sha256(readFileSync(kittyPatchPath));
  if (kitty !== pin.kittyExtensionSha256)
    throw new Error("Ghostty kitty 图片补丁 SHA-256 与 ghostty.json 的锁定值不符。");
  const cwd = sha256(readFileSync(cwdPatchPath));
  if (cwd !== pin.outputCwdExtensionSha256)
    throw new Error("Ghostty output directory patch digest does not match ghostty.json.");
  return {
    ghosttyCommit: pin.commit,
    searchExtensionSha256: search,
    kittyExtensionSha256: kitty,
    outputCwdExtensionSha256: cwd,
    wasmExtensionSha256: sha256(readFileSync(extensionPath)),
  };
}

function cacheRoot(): string {
  const xdg = process.env.XDG_CACHE_HOME;
  return join(xdg && xdg !== "" ? xdg : join(homedir(), ".cache"), "sigo");
}

/** Ghostty source at the pinned commit: download tarball if missing from cache, verify sha256, extract, and write the commit marker. */
async function ensureGhosttySource(pin: GhosttyPin): Promise<string> {
  const given = process.env.GHOSTTY_SRC;
  if (given) return given;
  const dir = join(cacheRoot(), "ghostty", pin.commit);
  const marker = join(dir, ".sigo-ghostty-commit");
  if (existsSync(marker) && readFileSync(marker, "utf8").trim() === pin.commit) return dir;

  const url = `https://github.com/ghostty-org/ghostty/archive/${pin.commit}.tar.gz`;
  console.error(`下载 Ghostty ${pin.commit.slice(0, 8)} 源码：${url}`);
  const response = await fetch(url);
  if (!response.ok) throw new Error(`下载 Ghostty 源码失败：HTTP ${response.status}`);
  const archive = Buffer.from(await response.arrayBuffer());
  const digest = sha256(archive);
  if (digest !== pin.sha256)
    throw new Error(`Ghostty 源码包校验和不符：期望 ${pin.sha256}，实际 ${digest}`);

  const staging = `${dir}.partial`;
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { recursive: true });
  const tarball = join(staging, "source.tar.gz");
  writeFileSync(tarball, archive);
  execFileSync("tar", ["-xzf", tarball, "-C", staging, "--strip-components=1"], {
    stdio: "inherit",
  });
  rmSync(tarball);
  writeFileSync(join(staging, ".sigo-ghostty-commit"), `${pin.commit}\n`);
  rmSync(dir, { recursive: true, force: true });
  renameSync(staging, dir);
  return dir;
}

/**
 * Prepare build source under package target/: pinned commit, local VT patches, and wasm extension (copy zig/sigo_vt.zig and
 * import it from lib_vt.zig's wasm export block). The shared cache is read-only input.
 */
export async function prepareSource(inputs: BuildInputs): Promise<string> {
  const pin = readPin();
  const source = await ensureGhosttySource(pin);
  if (readFileSync(join(source, ".sigo-ghostty-commit"), "utf8").trim() !== pin.commit)
    throw new Error("Ghostty 源码提交标记与锁定值不符。");
  const root = join(packageRoot, "target", "ghostty-source");
  const id = `${pin.commit.slice(0, 12)}-${inputs.searchExtensionSha256.slice(0, 12)}-${inputs.kittyExtensionSha256.slice(0, 12)}-${inputs.outputCwdExtensionSha256.slice(0, 12)}-${inputs.wasmExtensionSha256.slice(0, 12)}`;
  const output = join(root, id);
  const marker = ".sigo-wasm-inputs";
  if (existsSync(join(output, marker))) return output;

  mkdirSync(root, { recursive: true });
  const temporary = mkdtempSync(join(root, "stage-"));
  const staged = join(temporary, "source");
  try {
    cpSync(source, staged, { recursive: true, mode: constants.COPYFILE_FICLONE });
    // Do not carry over zig-out / .zig-cache from a previous build.
    rmSync(join(staged, "zig-out"), { recursive: true, force: true });
    rmSync(join(staged, ".zig-cache"), { recursive: true, force: true });
    for (const patch of [searchPatchPath, kittyPatchPath, cwdPatchPath])
      execFileSync("git", ["apply", "--no-index", patch], {
        cwd: staged,
        env: { ...process.env, GIT_CEILING_DIRECTORIES: dirname(staged) },
        stdio: "inherit",
      });
    cpSync(extensionPath, join(staged, "src", "sigo_vt.zig"));
    const libVt = join(staged, "src", "lib_vt.zig");
    const text = readFileSync(libVt, "utf8");
    if (text.split(HOOK_AFTER).length !== 2)
      throw new Error("lib_vt.zig 里找不到唯一的 wasm 分配器导出行，无法接入 sigo_vt.zig。");
    writeFileSync(libVt, text.replace(HOOK_AFTER, `${HOOK_AFTER}${HOOK}`));
    writeFileSync(join(staged, marker), `${JSON.stringify(inputs)}\n`);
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

function version(command: string, args: readonly string[]): string | undefined {
  try {
    return execFileSync(command, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    // Probe: treat missing command or execution failure as unavailable.
    return undefined;
  }
}

/** Find Zig: `ZIG` -> `zig` on PATH -> Homebrew `zig@0.16`. Only accepts the major.minor version required by ghostty.json. */
export function findZig(): string | undefined {
  const wanted = `${readPin().zig}.`;
  const candidates = [
    process.env.ZIG,
    "zig",
    "/opt/homebrew/opt/zig@0.16/bin/zig",
    "/usr/local/opt/zig@0.16/bin/zig",
  ];
  for (const candidate of candidates) {
    if (!candidate) continue;
    if (version(candidate, ["version"])?.startsWith(wanted)) return candidate;
  }
  return undefined;
}

/** Compile wasm (ReleaseSmall, wasm32-freestanding) and return the artifact bytes. */
export function compileWasm(zig: string, source: string): Uint8Array {
  const prefix = join(packageRoot, "target", "zig-out");
  const cacheDir = join(packageRoot, "target", "zig-cache");
  rmSync(prefix, { recursive: true, force: true });
  // Ghostty's source archive has no Git metadata; do not let its version probe see Sigo tags.
  // Also drop ZIG_LOCAL_CACHE_DIR (mlugg/setup-zig points local and global cache at the same directory)
  // and serialize build steps with -j1 to avoid intermittent Zig 0.16 parallel codegen/cache drift.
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
