// Candidate commit and package identity binding for reproducible Desktop benchmark evidence
// (ADR-0093, SIGO-1140). Records app version, full commit, and digests for summary/evidence.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  readlinkSync,
} from "node:fs";
import { basename, join, resolve } from "node:path";

import { z } from "zod";

import type { CandidateIdentity, SignedPackageIdentity } from "./idle-types.ts";
import type { AppBuildMode } from "./product-env.ts";

const COMMIT_RE = /^[0-9a-f]{40}$/;
const DIGEST_RE = /^[0-9a-f]{64}$/;
const MIB = 1024 * 1024;

export function sha256Hex(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

export function sha256FileHex(filePath: string): string {
  const hash = createHash("sha256");
  const fd = openSync(filePath, "r");
  try {
    const buffer = Buffer.allocUnsafe(MIB);
    for (;;) {
      const bytesRead = readSync(fd, buffer, 0, buffer.length, null);
      if (bytesRead === 0) break;
      hash.update(buffer.subarray(0, bytesRead));
    }
  } finally {
    closeSync(fd);
  }
  return hash.digest("hex");
}

/** Deterministic digest over a bundle tree (relative paths, file bytes, and symlink targets). */
export function sha256DirectoryHex(root: string): string {
  const hash = createHash("sha256");
  const walk = (absolute: string, relativePath: string): void => {
    const stat = lstatSync(absolute);
    if (stat.isSymbolicLink()) {
      hash.update(`L\0${relativePath}\0${readlinkSync(absolute)}\n`);
      return;
    }
    if (stat.isDirectory()) {
      hash.update(`D\0${relativePath}\n`);
      for (const name of readdirSync(absolute).sort()) {
        walk(join(absolute, name), relativePath ? `${relativePath}/${name}` : name);
      }
      return;
    }
    if (stat.isFile()) {
      hash.update(`F\0${relativePath}\0${stat.size}\0${sha256FileHex(absolute)}\n`);
    }
  };
  walk(root, "");
  return hash.digest("hex");
}

function normalizeCommit(raw: string, label: string): string {
  const value = raw.trim().toLowerCase();
  if (!COMMIT_RE.test(value)) {
    throw new Error(`${label} must be a full 40-character Git commit SHA, got "${raw}".`);
  }
  return value;
}

function normalizeDigest(raw: string, label: string): string {
  const value = raw.trim().toLowerCase();
  if (!DIGEST_RE.test(value)) {
    throw new Error(`${label} must be a 64-character lowercase SHA-256 hex digest, got "${raw}".`);
  }
  return value;
}

export interface AppVersionInfo {
  readonly version: string;
  readonly build?: string;
  readonly source: "info-plist" | "nsh.json";
}

/** Reads packaged app version/build from `Contents/Info.plist`, falling back to `nsh.json`. */
export function readAppVersionInfo(appBundlePath: string): AppVersionInfo | undefined {
  const plistPath = join(appBundlePath, "Contents", "Info.plist");
  if (existsSync(plistPath)) {
    const raw = readFileSync(plistPath, "utf8");
    const version = /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/
      .exec(raw)?.[1]
      ?.trim();
    const build = /<key>CFBundleVersion<\/key>\s*<string>([^<]+)<\/string>/.exec(raw)?.[1]?.trim();
    if (version) {
      return { version, ...(build && { build }), source: "info-plist" };
    }
  }
  const nshPath = join(appBundlePath, "Contents", "Resources", "nsh.json");
  const contentsPath = join(appBundlePath, "Contents", "nsh.json");
  const fallbackPath = existsSync(nshPath)
    ? nshPath
    : existsSync(contentsPath)
      ? contentsPath
      : join(appBundlePath, "nsh.json");
  if (existsSync(fallbackPath)) {
    try {
      const parsed = JSON.parse(readFileSync(fallbackPath, "utf8")) as unknown;
      if (
        typeof parsed === "object" &&
        parsed !== null &&
        "version" in parsed &&
        typeof parsed.version === "string" &&
        parsed.version.trim()
      ) {
        const build =
          "build" in parsed && typeof parsed.build === "number" ? String(parsed.build) : undefined;
        return { version: parsed.version.trim(), ...(build && { build }), source: "nsh.json" };
      }
    } catch {
      // Fall through to undefined when package metadata is malformed.
    }
  }
  return undefined;
}

export interface GitIdentity {
  readonly head: string;
  readonly dirty: boolean;
}

export function detectGitIdentity(repoRoot: string): GitIdentity | undefined {
  try {
    const head = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (!COMMIT_RE.test(head)) return undefined;
    const status = execFileSync("git", ["status", "--porcelain", "--untracked-files=no"], {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return { head, dirty: status.length > 0 };
  } catch {
    return undefined;
  }
}

export interface CandidateIdentityInput {
  readonly appBundlePath: string;
  readonly appMode: AppBuildMode;
  readonly runner: {
    readonly machine: string;
    readonly chip: string;
    readonly os: string;
    readonly hcVersion: string;
  };
  readonly repoRoot: string;
  readonly candidateCommit?: string;
  readonly packageDigest?: string;
  readonly packageArchivePath?: string;
  readonly packageVersion?: string;
  readonly signedPackageAppPath?: string;
  readonly signedPackageManifestPath?: string;
  readonly daemonBinaryPath?: string;
  readonly capturedAt?: string;
  readonly readGit?: () => GitIdentity | undefined;
}

const releaseManifestSchema = z.object({
  version: z.string().min(1),
  commit: z.string().regex(COMMIT_RE),
  tag: z.string().min(1),
  workflow: z.string().min(1),
  files: z
    .array(
      z.object({
        name: z.string().min(1),
        size: z.number().int().nonnegative(),
        sha256: z.string().regex(DIGEST_RE),
      }),
    )
    .min(1),
});

function resolveSignedPackageIdentity(params: {
  readonly input: CandidateIdentityInput;
  readonly candidateCommit: string;
  readonly packageVersion: string;
  readonly archivePath: string | undefined;
  readonly archiveDigest: string | undefined;
  readonly archiveBytes: number | undefined;
}): SignedPackageIdentity {
  const { input, candidateCommit, packageVersion, archivePath, archiveDigest, archiveBytes } =
    params;
  if (!input.signedPackageAppPath || !input.signedPackageManifestPath) {
    throw new Error(
      "Signed package binding requires both --signed-package-app <extracted Sigo.app> and --signed-package-manifest <release-manifest.json>.",
    );
  }
  if (!archivePath || !archiveDigest || archiveBytes === undefined) {
    throw new Error(
      "Signed package binding requires --package-archive pointing to the exact signed release archive.",
    );
  }
  const signedApp = resolve(input.signedPackageAppPath);
  const signedManifest = resolve(input.signedPackageManifestPath);
  const signedExecutable = resolveExecutablePath(signedApp);
  const signedDaemon = join(signedApp, "Contents", "Resources", "host-daemon", "sigo");
  if (!existsSync(signedExecutable) || !existsSync(signedDaemon)) {
    throw new Error(
      `Extracted signed package is missing its app executable or bundled Host daemon: ${signedApp}`,
    );
  }
  const signedVersion = readAppVersionInfo(signedApp);
  if (!signedVersion || signedVersion.version !== packageVersion) {
    throw new Error(
      `Extracted signed app version "${signedVersion?.version ?? "missing"}" does not match measured package version "${packageVersion}".`,
    );
  }
  let manifestRaw: unknown;
  try {
    manifestRaw = JSON.parse(readFileSync(signedManifest, "utf8")) as unknown;
  } catch (error) {
    throw new Error(
      `Could not read signed release manifest ${signedManifest}: ${error instanceof Error ? error.message : String(error)}.`,
      { cause: error },
    );
  }
  const parsedManifest = releaseManifestSchema.safeParse(manifestRaw);
  if (!parsedManifest.success) {
    throw new Error(`Signed release manifest is invalid: ${parsedManifest.error.message}`);
  }
  const manifest = parsedManifest.data;
  if (manifest.commit !== candidateCommit) {
    throw new Error(
      `Signed release manifest commit ${manifest.commit} does not match candidate commit ${candidateCommit}.`,
    );
  }
  if (manifest.version !== packageVersion) {
    throw new Error(
      `Signed release manifest version ${manifest.version} does not match package version ${packageVersion}.`,
    );
  }
  const expectedTag = `desktop-v${packageVersion}`;
  if (manifest.tag !== expectedTag) {
    throw new Error(`Signed release manifest tag ${manifest.tag} does not match ${expectedTag}.`);
  }
  const archiveName = basename(archivePath);
  const archiveEntry = manifest.files.find((entry) => entry.name === archiveName);
  if (
    !archiveEntry ||
    archiveEntry.size !== archiveBytes ||
    archiveEntry.sha256 !== archiveDigest
  ) {
    throw new Error(
      `Signed release manifest does not bind archive ${archiveName} (${archiveBytes} bytes, sha256 ${archiveDigest}).`,
    );
  }
  if (!input.daemonBinaryPath) {
    throw new Error(
      "Signed package binding requires --daemon-bin pointing at the extracted signed package's Host daemon binary.",
    );
  }
  const measuredDaemon = resolve(input.daemonBinaryPath);
  if (!existsSync(measuredDaemon)) {
    throw new Error(`Measured Host daemon binary not found: ${measuredDaemon}`);
  }
  const daemonExecutableDigestSha256 = sha256FileHex(signedDaemon);
  const measuredDaemonExecutableDigestSha256 = sha256FileHex(measuredDaemon);
  if (measuredDaemonExecutableDigestSha256 !== daemonExecutableDigestSha256) {
    throw new Error(
      `Measured Host daemon ${measuredDaemon} (sha256 ${measuredDaemonExecutableDigestSha256}) is not the signed package's bundled daemon (sha256 ${daemonExecutableDigestSha256}).`,
    );
  }
  return {
    verified: true,
    manifestCommit: manifest.commit,
    manifestVersion: manifest.version,
    manifestTag: manifest.tag,
    archiveName,
    archiveSha256: archiveDigest,
    appBundleDigestSha256: sha256DirectoryHex(signedApp),
    appExecutableDigestSha256: sha256FileHex(signedExecutable),
    daemonExecutableDigestSha256,
    measuredDaemonExecutableDigestSha256,
  };
}

function resolveExecutablePath(appBundlePath: string): string {
  return appBundlePath.endsWith("/Contents/MacOS/Sigo")
    ? appBundlePath
    : join(appBundlePath, "Contents", "MacOS", "Sigo");
}

/**
 * Resolves candidate identity from the packaged `Sigo.app` plus explicit CLI/release inputs.
 * Explicit commit/digest/version bindings must be valid and consistent with the app metadata.
 */
export function resolveCandidateIdentity(input: CandidateIdentityInput): CandidateIdentity {
  const appBundlePath = resolve(input.appBundlePath);
  const executablePath = resolveExecutablePath(appBundlePath);
  if (!existsSync(executablePath)) {
    throw new Error(`Missing packaged Sigo executable for candidate identity: ${executablePath}`);
  }

  const git = (input.readGit ?? (() => detectGitIdentity(input.repoRoot)))();
  const explicitCommit =
    input.candidateCommit !== undefined
      ? normalizeCommit(input.candidateCommit, "--candidate-commit")
      : undefined;
  const candidateCommit = explicitCommit ?? git?.head;
  if (!candidateCommit) {
    throw new Error(
      "Could not resolve candidate commit from git HEAD; pass --candidate-commit <40-char SHA>.",
    );
  }
  const repoHead = git?.head ?? candidateCommit;

  const detectedVersion = readAppVersionInfo(appBundlePath);
  const explicitVersion = input.packageVersion?.trim();
  if (explicitVersion !== undefined && explicitVersion.length === 0) {
    throw new Error("--package-version must be a non-empty version string.");
  }
  if (
    explicitVersion !== undefined &&
    detectedVersion !== undefined &&
    explicitVersion !== detectedVersion.version
  ) {
    throw new Error(
      `--package-version "${explicitVersion}" does not match packaged app version "${detectedVersion.version}" (${detectedVersion.source}).`,
    );
  }
  const packageVersion = detectedVersion?.version ?? explicitVersion;
  if (!packageVersion) {
    throw new Error(
      "Could not determine package version from Contents/Info.plist or nsh.json; pass --package-version.",
    );
  }
  const packageVersionSource: CandidateIdentity["packageVersionSource"] =
    detectedVersion?.source ?? "explicit";

  const explicitDigest =
    input.packageDigest !== undefined
      ? normalizeDigest(input.packageDigest, "--package-digest")
      : undefined;
  const archivePath =
    input.packageArchivePath !== undefined ? resolve(input.packageArchivePath) : undefined;
  let archiveDigest: string | undefined;
  let archiveBytes: number | undefined;
  if (archivePath !== undefined) {
    if (!existsSync(archivePath)) {
      throw new Error(`Package archive not found: ${archivePath}`);
    }
    const stat = lstatSync(archivePath);
    if (!stat.isFile() || stat.size === 0) {
      throw new Error(`Package archive is not a non-empty file: ${archivePath}`);
    }
    archiveDigest = sha256FileHex(archivePath);
    archiveBytes = stat.size;
    if (explicitDigest !== undefined && explicitDigest !== archiveDigest) {
      throw new Error(
        `--package-digest ${explicitDigest} does not match archive sha256 ${archiveDigest} (${archivePath}).`,
      );
    }
  }

  const appBundleDigestSha256 = sha256DirectoryHex(appBundlePath);
  const appExecutableDigestSha256 = sha256FileHex(executablePath);
  const packageDigestSha256 = archiveDigest ?? explicitDigest ?? appBundleDigestSha256;
  const packageDigestSource: CandidateIdentity["packageDigestSource"] =
    archiveDigest !== undefined
      ? "archive"
      : explicitDigest !== undefined
        ? "provided"
        : "app-bundle";
  const signedPackage =
    input.signedPackageAppPath !== undefined || input.signedPackageManifestPath !== undefined
      ? resolveSignedPackageIdentity({
          input,
          candidateCommit,
          packageVersion,
          archivePath,
          archiveDigest,
          archiveBytes,
        })
      : undefined;

  return {
    repoHead,
    candidateCommit,
    commitMatchesRepo: candidateCommit === repoHead,
    commitExplicit: explicitCommit !== undefined,
    gitDirty: git?.dirty ?? false,
    packageVersion,
    ...(detectedVersion?.build !== undefined && { packageBuild: detectedVersion.build }),
    packageVersionSource,
    appMode: input.appMode,
    appBundle: appBundlePath,
    appExecutable: executablePath,
    appExecutableDigestSha256,
    appBundleDigestSha256,
    packageDigestSha256,
    packageDigestSource,
    ...(archivePath !== undefined && { packageArchivePath: archivePath }),
    ...(archiveBytes !== undefined && { packageArchiveBytes: archiveBytes }),
    packageDigestExplicit: explicitDigest !== undefined || archivePath !== undefined,
    ...(signedPackage !== undefined && { signedPackage }),
    runner: {
      machine: input.runner.machine,
      chip: input.runner.chip,
      os: input.runner.os,
      hcVersion: input.runner.hcVersion,
      nodeVersion: process.version,
      arch: process.arch,
    },
    capturedAt: input.capturedAt ?? new Date().toISOString(),
  };
}
