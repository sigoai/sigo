// Shared source, patch, and Zig compiler preparation for WebAssembly, iOS, Android, and native desktop Ghostty builds.
// Zero third-party npm dependencies so Rust build scripts (`sigo-vt-sys/build.rs`), Mobile scripts, and CI work standalone.
import { execFileSync } from "node:child_process";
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
import { tmpdir } from "node:os";
import { dirname, join, normalize, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { ghosttyCacheRoot, hasFile, pinnedArchive, retry, sha256 } from "./pinned-archive.ts";

export { ghosttyCacheRoot, sha256 };

export const ghosttyToolchainRoot: string = fileURLToPath(new URL(".", import.meta.url));
const targets = ["wasm", "ios", "android", "macos"] as const;
export type GhosttyTarget = (typeof targets)[number];

export interface MobileGhosttyAsset {
  readonly buildKey: string;
  readonly sha256: string;
}

export interface MobileGhosttyPrebuilds {
  readonly release: string;
  readonly ios: MobileGhosttyAsset;
  readonly android: MobileGhosttyAsset;
}

export interface GhosttyPatchEntry {
  readonly file: string;
  readonly sha256: string;
  readonly targets: readonly GhosttyTarget[];
}

export interface GhosttyPin {
  readonly commit: string;
  readonly sha256: string;
  readonly zig: {
    readonly version: string;
    readonly sha256: Readonly<Record<string, string>>;
  };
  readonly mobilePrebuilds?: MobileGhosttyPrebuilds | undefined;
  readonly patches: readonly GhosttyPatchEntry[];
}

const COMMIT_RE = /^[0-9a-f]{40}$/;
const DIGEST_RE = /^[0-9a-f]{64}$/;
const ZIG_VERSION_RE = /^\d+\.\d+\.\d+$/;
const PATCH_FILE_RE = /^[a-z0-9-]+\.patch$/;
const MOBILE_RELEASE_RE = /^mobile-ghostty-v[0-9]+\.[0-9]+\.[0-9]+$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function expectString(record: Record<string, unknown>, key: string, pattern: RegExp): string {
  const value = record[key];
  if (typeof value !== "string" || !pattern.test(value)) {
    throw new Error(`Invalid ghostty.json field "${key}".`);
  }
  return value;
}

function parseMobileAsset(value: unknown, label: string): MobileGhosttyAsset {
  if (!isRecord(value)) throw new Error(`Invalid ghostty.json field "${label}".`);
  return {
    buildKey: expectString(value, "buildKey", DIGEST_RE),
    sha256: expectString(value, "sha256", DIGEST_RE),
  };
}

function parseMobilePrebuilds(value: unknown): MobileGhosttyPrebuilds {
  if (!isRecord(value)) throw new Error('Invalid ghostty.json field "mobilePrebuilds".');
  return {
    release: expectString(value, "release", MOBILE_RELEASE_RE),
    ios: parseMobileAsset(value.ios, "mobilePrebuilds.ios"),
    android: parseMobileAsset(value.android, "mobilePrebuilds.android"),
  };
}

function isGhosttyTarget(value: unknown): value is GhosttyTarget {
  return typeof value === "string" && (targets as readonly string[]).includes(value);
}

function parseGhosttyPin(raw: unknown): GhosttyPin {
  if (!isRecord(raw)) throw new Error("ghostty.json must be a JSON object.");
  const commit = expectString(raw, "commit", COMMIT_RE);
  const digest = expectString(raw, "sha256", DIGEST_RE);

  if (!isRecord(raw.zig)) throw new Error('Invalid ghostty.json field "zig".');
  const zigVersion = expectString(raw.zig, "version", ZIG_VERSION_RE);
  if (!isRecord(raw.zig.sha256)) throw new Error('Invalid ghostty.json field "zig.sha256".');
  const zigSha256: Record<string, string> = {};
  for (const [host, checksum] of Object.entries(raw.zig.sha256)) {
    if (typeof checksum !== "string" || !DIGEST_RE.test(checksum)) {
      throw new Error(`Invalid ghostty.json Zig checksum for "${host}".`);
    }
    zigSha256[host] = checksum;
  }

  if (!Array.isArray(raw.patches)) throw new Error('Invalid ghostty.json field "patches".');
  const patches: GhosttyPatchEntry[] = raw.patches.map((entry, index) => {
    if (!isRecord(entry)) throw new Error(`Invalid ghostty.json patch entry at index ${index}.`);
    const file = expectString(entry, "file", PATCH_FILE_RE);
    const patchDigest = expectString(entry, "sha256", DIGEST_RE);
    if (!Array.isArray(entry.targets) || entry.targets.length === 0) {
      throw new Error(`Patch "${file}" must list at least one target.`);
    }
    const patchTargets: GhosttyTarget[] = entry.targets.map((target) => {
      if (!isGhosttyTarget(target)) {
        throw new Error(`Patch "${file}" has unknown target "${String(target)}".`);
      }
      return target;
    });
    return { file, sha256: patchDigest, targets: patchTargets };
  });

  const mobilePrebuilds =
    raw.mobilePrebuilds !== undefined ? parseMobilePrebuilds(raw.mobilePrebuilds) : undefined;

  return {
    commit,
    sha256: digest,
    zig: { version: zigVersion, sha256: zigSha256 },
    ...(mobilePrebuilds ? { mobilePrebuilds } : {}),
    patches,
  };
}

export function readGhosttyPin(root: string = ghosttyToolchainRoot): GhosttyPin {
  return parseGhosttyPin(JSON.parse(readFileSync(join(root, "ghostty.json"), "utf8")));
}

export function ghosttyPatches(
  pin: GhosttyPin,
  target: GhosttyTarget,
  root: string = ghosttyToolchainRoot,
): readonly { readonly file: string; readonly sha256: string; readonly path: string }[] {
  return pin.patches
    .filter((patch) => patch.targets.includes(target))
    .map((patch) => {
      const path = join(root, "patches", patch.file);
      if (sha256(readFileSync(path)) !== patch.sha256) {
        throw new Error(`Ghostty patch ${patch.file} failed its SHA-256 check.`);
      }
      return { file: patch.file, sha256: patch.sha256, path };
    });
}

export function ghosttyBuildKey(
  pin: GhosttyPin,
  target: GhosttyTarget,
  root: string = ghosttyToolchainRoot,
): string {
  const patches = ghosttyPatches(pin, target, root).map((patch) => [patch.file, patch.sha256]);
  return sha256(Buffer.from(JSON.stringify([pin.commit, pin.sha256, pin.zig.version, patches])));
}

const sourceMarker = ".sigo-ghostty-commit";

async function ghosttySource(pin: GhosttyPin): Promise<string> {
  const override = process.env.GHOSTTY_SRC;
  if (override) {
    if (readFileSync(join(override, sourceMarker), "utf8").trim() !== pin.commit) {
      throw new Error("GHOSTTY_SRC does not match the pinned Ghostty commit.");
    }
    return override;
  }
  const name = `Ghostty ${pin.commit.slice(0, 8)}`;
  const identity = `${pin.commit}-${pin.sha256}`;
  const directory = join(ghosttyCacheRoot(), "ghostty", identity);
  const ready = (path: string) => {
    const marker = join(path, sourceMarker);
    const digestMarker = join(path, ".sigo-ghostty-sha256");
    return (
      hasFile(marker) &&
      hasFile(digestMarker) &&
      readFileSync(marker, "utf8").trim() === pin.commit &&
      readFileSync(digestMarker, "utf8").trim() === pin.sha256 &&
      hasFile(join(path, "build.zig"))
    );
  };
  return pinnedArchive({
    name,
    directory,
    url: `https://github.com/ghostty-org/ghostty/archive/${pin.commit}.tar.gz`,
    sha256: pin.sha256,
    ready,
    stamp: (staged) => {
      writeFileSync(join(staged, sourceMarker), `${pin.commit}\n`);
      writeFileSync(join(staged, ".sigo-ghostty-sha256"), `${pin.sha256}\n`);
    },
  });
}

// Stage only the files that Git will touch for the check. Applying the complete
// sequence still validates dependent patches and collisions with existing files.
function patchInputs(patches: readonly { readonly path: string }[]): Set<string> | undefined {
  const inputs = new Set([""]);
  for (const { path } of patches) {
    const report = execFileSync(
      "git",
      ["apply", "--no-index", "--numstat", "-z", "--summary", path],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    ).split("\0");
    // Numstat only gives the destination of a rename or copy. Use the full
    // tree if the summary or a filename needs more than regular file copies.
    const summary = report.pop() ?? "";
    if (summary.split("\n").some((line) => line && !/^ (create|delete) mode /.test(line))) {
      return undefined;
    }
    for (const entry of report) {
      const file = entry.split("\t")[2];
      if (
        !file ||
        !/^[a-zA-Z0-9_./-]+$/.test(file) ||
        file.startsWith("/") ||
        file.split("/").includes("..")
      ) {
        return undefined;
      }
      for (let name = normalize(file); name !== "."; name = dirname(name)) inputs.add(name);
    }
  }
  return inputs;
}

async function stageSource(
  output: string,
  pin: GhosttyPin,
  target: GhosttyTarget,
  root: string,
  mode: "build" | "check",
): Promise<void> {
  const patches = ghosttyPatches(pin, target, root);
  const source = await ghosttySource(pin);
  const inputs = mode === "check" ? patchInputs(patches) : undefined;
  cpSync(source, output, {
    recursive: true,
    mode: constants.COPYFILE_FICLONE,
    filter: (path) =>
      (!inputs || inputs.has(relative(source, path))) &&
      ![".git", "zig-out", ".zig-cache"].some((name) => path === join(source, name)),
  });
  for (const patch of patches) {
    try {
      execFileSync("git", ["apply", "--no-index", patch.path], {
        cwd: output,
        env: { ...process.env, GIT_CEILING_DIRECTORIES: dirname(output) },
        stdio: ["ignore", "ignore", "pipe"],
      });
    } catch (error) {
      throw new Error(`Ghostty patch ${patch.file} does not apply for ${target}.`, {
        cause: error,
      });
    }
  }
}

/** Copy pinned source into a private build directory, then apply the verified patches in manifest order. */
export async function prepareGhosttySource(
  output: string,
  pin: GhosttyPin,
  target: GhosttyTarget,
  root: string = ghosttyToolchainRoot,
): Promise<void> {
  await stageSource(output, pin, target, root, "build");
}

/** Targets whose library carries the Sigo extension, `zig/sigo_vt.zig`. */
export type VtTarget = Extract<GhosttyTarget, "wasm" | "macos">;

const vtExtension = (root: string): string => join(root, "zig", "sigo_vt.zig");

/** Build key of a library with the Sigo extension: the Ghostty inputs and the extension source. */
export function vtBuildKey(
  pin: GhosttyPin,
  target: VtTarget,
  root: string = ghosttyToolchainRoot,
): string {
  const extension = sha256(readFileSync(vtExtension(root)));
  return sha256(Buffer.from(JSON.stringify([ghosttyBuildKey(pin, target, root), extension])));
}

/** Prepare the patched source with the Sigo extension that `sigo-vt.patch` imports. */
export async function prepareVtSource(
  output: string,
  pin: GhosttyPin,
  target: VtTarget,
  root: string = ghosttyToolchainRoot,
): Promise<void> {
  await prepareGhosttySource(output, pin, target, root);
  cpSync(vtExtension(root), join(output, "src", "sigo_vt.zig"));
}

export async function prepareGhosttyZig(pin: GhosttyPin): Promise<string> {
  const arch = { arm64: "aarch64", x64: "x86_64" }[process.arch as "arm64" | "x64"];
  const os = { darwin: "macos", linux: "linux", win32: "windows" }[
    process.platform as "darwin" | "linux" | "win32"
  ];
  const host = `${arch}-${os}`;
  const checksum = pin.zig.sha256[host];
  if (!checksum)
    throw new Error(`Ghostty has no pinned Zig compiler for ${process.arch}-${process.platform}.`);
  const { version } = pin.zig;
  const directory = join(ghosttyCacheRoot(), "zig", `zig-${host}-${version}-${checksum}`);
  const executable = os === "windows" ? "zig.exe" : "zig";
  const extension = os === "windows" ? "zip" : "tar.xz";
  await pinnedArchive({
    name: `Zig ${version}`,
    directory,
    url: `https://ziglang.org/download/${version}/zig-${host}-${version}.${extension}`,
    sha256: checksum,
    ready: (path) => hasFile(join(path, executable)),
  });
  return join(directory, executable);
}

export async function verifyGhosttyPatches(root: string = ghosttyToolchainRoot): Promise<void> {
  const pin = readGhosttyPin(root);
  const stagingRoot = mkdtempSync(join(tmpdir(), "sigo-ghostty-check-"));
  try {
    for (const target of targets) {
      await stageSource(join(stagingRoot, target), pin, target, root, "check");
    }
  } finally {
    rmSync(stagingRoot, { recursive: true, force: true });
  }
}

const CARGO_TO_ZIG_TARGET: Readonly<Record<string, string>> = {
  "aarch64-apple-darwin": "aarch64-macos",
  "x86_64-apple-darwin": "x86_64-macos",
  "x86_64-unknown-linux-gnu": "x86_64-linux-gnu",
  "aarch64-unknown-linux-gnu": "aarch64-linux-gnu",
  "x86_64-unknown-linux-musl": "x86_64-linux-musl",
  "aarch64-unknown-linux-musl": "aarch64-linux-musl",
  "x86_64-pc-windows-msvc": "x86_64-windows-msvc",
  "aarch64-pc-windows-msvc": "aarch64-windows-msvc",
  "x86_64-pc-windows-gnu": "x86_64-windows-gnu",
};

export function zigTargetForCargoTriple(cargoTriple: string): string {
  const mapped = CARGO_TO_ZIG_TARGET[cargoTriple];
  if (!mapped) {
    throw new Error(`Unsupported Cargo target triple for native libghostty-vt: ${cargoTriple}`);
  }
  return mapped;
}

export function defaultHostCargoTriple(): string {
  if (process.platform === "darwin") {
    return process.arch === "arm64" ? "aarch64-apple-darwin" : "x86_64-apple-darwin";
  }
  if (process.platform === "linux") {
    return process.arch === "arm64" ? "aarch64-unknown-linux-gnu" : "x86_64-unknown-linux-gnu";
  }
  throw new Error(`Unsupported host platform for native libghostty-vt: ${process.platform}`);
}

/**
 * Run a Zig build again when it fails, because the build also downloads its packages. Packages that
 * already arrived stay in the global Zig cache, so a retry downloads only the missing ones.
 */
export async function runZigBuild(
  zig: string,
  args: readonly string[],
  source: string,
  env: NodeJS.ProcessEnv,
): Promise<void> {
  await retry("build libghostty-vt", () => {
    execFileSync(zig, args, { cwd: source, env, stdio: ["ignore", "inherit", "inherit"] });
  });
}

export interface NativeBuildOptions {
  readonly targetTriple?: string;
  readonly optimize?: "ReleaseFast" | "ReleaseSafe" | "ReleaseSmall" | "Debug";
  readonly root?: string;
}

function isNativeCacheReady(dir: string): boolean {
  return hasFile(join(dir, ".sigo-native-ready")) && hasFile(join(dir, "lib", "libghostty-vt.a"));
}

/**
 * Build (or reuse from cache) static `libghostty-vt.a` for the given Cargo target triple using
 * the `macos` native patch set and the Sigo extension, and return its `lib` directory.
 */
export async function buildNativeLibVt(options: NativeBuildOptions = {}): Promise<string> {
  const root = options.root ?? ghosttyToolchainRoot;
  const targetTriple = options.targetTriple ?? defaultHostCargoTriple();
  const optimize = options.optimize ?? "ReleaseFast";
  const zigTarget = zigTargetForCargoTriple(targetTriple);
  const pin = readGhosttyPin(root);
  const buildKey = sha256(
    Buffer.from(JSON.stringify([vtBuildKey(pin, "macos", root), targetTriple, optimize])),
  );

  const cacheParent = join(ghosttyCacheRoot(), "ghostty-native", targetTriple);
  const cacheEntry = join(cacheParent, buildKey);
  const libDir = join(cacheEntry, "lib");
  const archive = join(libDir, "libghostty-vt.a");
  const readyMarker = join(cacheEntry, ".sigo-native-ready");

  if (isNativeCacheReady(cacheEntry)) return libDir;

  const zig = await prepareGhosttyZig(pin);
  const workspace = mkdtempSync(join(tmpdir(), "sigo-ghostty-native-"));
  mkdirSync(cacheParent, { recursive: true });
  const cacheStaging = mkdtempSync(join(cacheParent, ".stage-"));
  try {
    const source = join(workspace, "ghostty");
    await prepareVtSource(source, pin, "macos", root);
    const prefix = join(workspace, "zig-out");
    const env: NodeJS.ProcessEnv = { ...process.env, GIT_CEILING_DIRECTORIES: workspace };
    delete env.ZIG_LOCAL_CACHE_DIR;

    const zigArgs = [
      "build",
      "-Demit-lib-vt",
      "-Demit-xcframework=false",
      `-Dtarget=${zigTarget}`,
      `-Doptimize=${optimize}`,
      "--prefix",
      prefix,
    ];
    console.error(
      `Building native libghostty-vt for ${targetTriple} (${zigTarget}, ${optimize})...`,
    );
    await runZigBuild(zig, zigArgs, source, env);

    const staged = join(cacheStaging, "entry");
    mkdirSync(join(staged, "lib"), { recursive: true });
    cpSync(join(prefix, "lib", "libghostty-vt.a"), join(staged, "lib", "libghostty-vt.a"));
    if (existsSync(join(prefix, "include"))) {
      cpSync(join(prefix, "include"), join(staged, "include"), { recursive: true });
    }
    writeFileSync(join(staged, ".sigo-native-ready"), `${buildKey}\n`);
    try {
      renameSync(staged, cacheEntry);
    } catch (error) {
      if (!isNativeCacheReady(cacheEntry)) throw error;
    }
    if (!hasFile(archive) || !hasFile(readyMarker)) {
      throw new Error(`Native libghostty-vt archive missing after build: ${archive}`);
    }
    return libDir;
  } finally {
    rmSync(workspace, { recursive: true, force: true });
    rmSync(cacheStaging, { recursive: true, force: true });
  }
}
