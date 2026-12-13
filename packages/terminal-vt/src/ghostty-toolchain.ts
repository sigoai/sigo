// Shared source and compiler preparation for the WebAssembly and native Ghostty builds.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  constants,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { z } from "zod";

export const packageRoot: string = fileURLToPath(new URL("..", import.meta.url));
const targets = ["wasm", "ios", "android"] as const;
export type GhosttyTarget = (typeof targets)[number];

const digest = z.string().regex(/^[0-9a-f]{64}$/);
interface MobileGhosttyAsset {
  readonly buildKey: string;
  readonly sha256: string;
}

interface MobileGhosttyPrebuilds {
  readonly release: string;
  readonly ios: MobileGhosttyAsset;
  readonly android: MobileGhosttyAsset;
}

const mobileAsset = z.object({ buildKey: digest, sha256: digest });
const mobilePrebuilds: z.ZodType<MobileGhosttyPrebuilds> = z.object({
  release: z.string().regex(/^mobile-ghostty-v[0-9]+\.[0-9]+\.[0-9]+$/),
  ios: mobileAsset,
  android: mobileAsset,
});

export interface GhosttyPin {
  readonly commit: string;
  readonly sha256: string;
  readonly zig: {
    readonly version: string;
    readonly sha256: Readonly<Record<string, string>>;
  };
  readonly mobilePrebuilds?: MobileGhosttyPrebuilds | undefined;
  readonly patches: readonly {
    readonly file: string;
    readonly sha256: string;
    readonly targets: readonly GhosttyTarget[];
  }[];
}

const pinSchema: z.ZodType<GhosttyPin> = z.object({
  commit: z.string().regex(/^[0-9a-f]{40}$/),
  sha256: digest,
  zig: z.object({
    version: z.string().regex(/^\d+\.\d+\.\d+$/),
    sha256: z.record(z.string(), digest),
  }),
  mobilePrebuilds: mobilePrebuilds.optional(),
  patches: z.array(
    z.object({
      file: z.string().regex(/^[a-z0-9-]+\.patch$/),
      sha256: digest,
      targets: z.array(z.enum(targets)).min(1),
    }),
  ),
});

export function readGhosttyPin(root: string = packageRoot): GhosttyPin {
  return pinSchema.parse(JSON.parse(readFileSync(join(root, "ghostty.json"), "utf8")));
}

export function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function ghosttyPatches(
  pin: GhosttyPin,
  target: GhosttyTarget,
  root: string = packageRoot,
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

export function ghosttyBuildKey(pin: GhosttyPin, target: GhosttyTarget): string {
  const patches = ghosttyPatches(pin, target).map((patch) => [patch.file, patch.sha256]);
  return sha256(Buffer.from(JSON.stringify([pin.commit, pin.sha256, pin.zig.version, patches])));
}

export function ghosttyCacheRoot(): string {
  return join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "sigo");
}

async function download(url: string, expected: string, name: string): Promise<Buffer> {
  console.error(`Downloading ${name} from ${url}`);
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not download ${name}: HTTP ${response.status}.`);
  const archive = Buffer.from(await response.arrayBuffer());
  const actual = sha256(archive);
  if (actual !== expected) {
    throw new Error(
      `${name} archive failed its SHA-256 check: expected ${expected}, got ${actual}.`,
    );
  }
  return archive;
}

function hasFile(path: string): boolean {
  const info = lstatSync(path, { throwIfNoEntry: false });
  return info?.isFile() === true && info.size > 0;
}

function cacheArchive(
  directory: string,
  archive: Buffer,
  name: string,
  ready: (path: string) => boolean,
  stamp?: (path: string) => void,
): void {
  const parent = dirname(directory);
  mkdirSync(parent, { recursive: true });
  const temporary = mkdtempSync(join(parent, ".stage-"));
  const staged = join(temporary, "output");
  try {
    const path = join(temporary, "archive");
    writeFileSync(path, archive);
    mkdirSync(staged);
    execFileSync("tar", ["-xf", path, "--strip-components=1", "-C", staged], { stdio: "inherit" });
    stamp?.(staged);
    if (!ready(staged)) throw new Error(`${name} archive was incomplete after extraction.`);
    try {
      renameSync(staged, directory);
    } catch (error) {
      // A concurrent process may have installed an already verified copy.
      if (ready(directory)) return;
      if (!existsSync(directory)) throw error;
      throw new Error(`Incomplete ${name} cache at ${directory}. Remove it and retry.`, {
        cause: error,
      });
    }
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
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
  if (ready(directory)) return directory;
  if (existsSync(directory))
    throw new Error(`Incomplete ${name} cache at ${directory}. Remove it and retry.`);
  const url = `https://github.com/ghostty-org/ghostty/archive/${pin.commit}.tar.gz`;
  const archive = await download(url, pin.sha256, name);
  cacheArchive(directory, archive, name, ready, (staged) => {
    writeFileSync(join(staged, sourceMarker), `${pin.commit}\n`);
    writeFileSync(join(staged, ".sigo-ghostty-sha256"), `${pin.sha256}\n`);
  });
  return directory;
}

/** Copy pinned source into a private build directory, then apply the verified patches in manifest order. */
export async function prepareGhosttySource(
  output: string,
  pin: GhosttyPin,
  target: GhosttyTarget,
  root: string = packageRoot,
): Promise<void> {
  const patches = ghosttyPatches(pin, target, root);
  const source = await ghosttySource(pin);
  cpSync(source, output, {
    recursive: true,
    mode: constants.COPYFILE_FICLONE,
    filter: (path) =>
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
  const ready = (path: string) => hasFile(join(path, executable));
  const binary = join(directory, executable);
  if (ready(directory)) return binary;
  const name = `Zig ${version}`;
  if (existsSync(directory))
    throw new Error(`Incomplete ${name} cache at ${directory}. Remove it and retry.`);

  const extension = os === "windows" ? "zip" : "tar.xz";
  const archive = await download(
    `https://ziglang.org/download/${version}/zig-${host}-${version}.${extension}`,
    checksum,
    name,
  );
  cacheArchive(directory, archive, name, ready);
  return binary;
}

export async function verifyGhosttyPatches(root: string = packageRoot): Promise<void> {
  const pin = readGhosttyPin(root);
  const stagingRoot = mkdtempSync(join(tmpdir(), "sigo-ghostty-check-"));
  try {
    for (const target of targets) {
      await prepareGhosttySource(join(stagingRoot, target), pin, target, root);
    }
  } finally {
    rmSync(stagingRoot, { recursive: true, force: true });
  }
}
