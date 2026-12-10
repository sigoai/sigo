#!/usr/bin/env node
import { createHash } from "node:crypto";
import {
  createReadStream,
  existsSync,
  mkdirSync,
  openSync,
  closeSync,
  readFileSync,
  readSync,
  readdirSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync, inflateRawSync } from "node:zlib";

import { z } from "zod";

import {
  compareSemver,
  defaultReleaseNotesUrl,
  RELEASE_CHANNEL_YML_FILES,
  releaseArtifactNames,
  releaseUrlSchema,
  semverSchema,
  UPDATE_CHANNEL,
  UPDATE_PLATFORM_KEYS,
  updateManifestSchema,
  type UpdateManifest,
  type UpdatePlatformKey,
  type UpdatePlatformMode,
} from "../src/update-manifest.ts";

export type UpdateManifestGenerationErrorCode =
  | "invalid_version"
  | "invalid_options"
  | "missing_artifact"
  | "filename_mismatch"
  | "corrupt_artifact"
  | "checksum_mismatch"
  | "invalid_manifest";

export class UpdateManifestGenerationError extends Error {
  readonly code: UpdateManifestGenerationErrorCode;

  constructor(code: UpdateManifestGenerationErrorCode, message: string) {
    super(message);
    this.name = "UpdateManifestGenerationError";
    this.code = code;
  }
}

export interface GeneratedArtifactDigest {
  fileName: string;
  sha512: string;
  sha256: string;
  size: number;
  blockMapSize?: number;
}

export interface ElectronUpdaterFileEntry {
  url: string;
  sha512: string;
  size: number;
  blockMapSize?: number;
}

export interface ElectronUpdaterYamlInfo {
  version: string;
  files: readonly [ElectronUpdaterFileEntry, ...ElectronUpdaterFileEntry[]];
  releaseDate: string;
}

export interface GenerateUpdateManifestsOptions {
  version: string;
  artifactsDir: string;
  outputDir?: string;
  channelManifestPath?: string;
  publishedAt?: string;
  minimumVersion?: string;
  releaseNotesUrl?: string;
  checksumsFile?: string;
  platformDownloadUrls?: Partial<Record<UpdatePlatformKey, string>>;
  platformModes?: Partial<Record<UpdatePlatformKey, UpdatePlatformMode>>;
}

export interface GenerateUpdateManifestsResult {
  manifest: UpdateManifest;
  latestMacYml: string;
  latestLinuxYml: string;
  latestLinuxArm64Yml: string;
  files: {
    manifestJson: string;
    channelManifestJson?: string;
    latestMacYml: string;
    latestLinuxYml: string;
    latestLinuxArm64Yml: string;
  };
  artifacts: {
    macArm64Zip: GeneratedArtifactDigest;
    macX64Zip: GeneratedArtifactDigest;
    linuxX64AppImage: GeneratedArtifactDigest;
    linuxArm64AppImage: GeneratedArtifactDigest;
  };
}

const DEFAULT_PLATFORM_MODES: Record<UpdatePlatformKey, UpdatePlatformMode> = {
  "darwin-arm64": "auto",
  "darwin-x64": "auto",
  "linux-x64": "auto",
  "linux-arm64": "auto",
  "win32-x64": "manual",
};

const ZIP_LOCAL_HEADER_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const ELF_HEADER_MAGIC = Buffer.from([0x7f, 0x45, 0x4c, 0x46]);
const MAX_EMBEDDED_BLOCKMAP_BYTES = 16 * 1024 * 1024;
const PUBLISHED_AT_SCHEMA = z.iso.datetime({ offset: true });
const SHA256_LINE_RE = /^([0-9a-fA-F]{64}) [ *](.+)$/;
const SIGO_ARTIFACT_RE =
  /^Sigo-(.+)-(mac|linux|win)-(arm64|x64)\.(dmg|zip|zip\.blockmap|dmg\.blockmap|AppImage|unsigned\.exe|exe)$/;

const blockMapFileSchema = z.object({
  name: z.string().min(1),
  offset: z.number().int().nonnegative(),
  checksums: z.array(z.string().min(1)).min(1),
  sizes: z.array(z.number().int().positive()).min(1),
});

const blockMapSchema = z
  .object({
    version: z.literal("2"),
    files: z.array(blockMapFileSchema).min(1),
  })
  .superRefine((blockMap, ctx) => {
    for (let index = 0; index < blockMap.files.length; index += 1) {
      const file = blockMap.files[index];
      if (file && file.checksums.length !== file.sizes.length) {
        ctx.addIssue({
          code: "custom",
          path: ["files", index],
          message: "Blockmap checksums and sizes arrays must have equal length.",
        });
      }
    }
  });

export function renderElectronUpdaterYaml(info: ElectronUpdaterYamlInfo): string {
  const primary = info.files[0];
  const lines: string[] = [`version: ${info.version}`, "files:"];
  for (const file of info.files) {
    lines.push(`  - url: ${file.url}`);
    lines.push(`    sha512: ${file.sha512}`);
    lines.push(`    size: ${file.size}`);
    if (file.blockMapSize !== undefined) {
      lines.push(`    blockMapSize: ${file.blockMapSize}`);
    }
  }
  lines.push(`path: ${primary.url}`);
  lines.push(`sha512: ${primary.sha512}`);
  lines.push(`releaseDate: '${info.releaseDate}'`);
  return `${lines.join("\n")}\n`;
}

function readHeaderBytes(filePath: string, length: number): Buffer {
  const fd = openSync(filePath, "r");
  try {
    const buffer = Buffer.alloc(length);
    const bytesRead = readSync(fd, buffer, 0, length, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    closeSync(fd);
  }
}

function readRegularNonEmptyFileSize(filePath: string, fileName: string): number {
  if (!existsSync(filePath)) {
    throw new UpdateManifestGenerationError(
      "missing_artifact",
      `Missing required release artifact: ${fileName}`,
    );
  }
  const stats = statSync(filePath);
  if (!stats.isFile()) {
    throw new UpdateManifestGenerationError(
      "corrupt_artifact",
      `Release artifact is not a regular file: ${fileName}`,
    );
  }
  if (stats.size <= 0) {
    throw new UpdateManifestGenerationError(
      "corrupt_artifact",
      `Release artifact is empty: ${fileName}`,
    );
  }
  return stats.size;
}

async function computeFileDigests(
  filePath: string,
): Promise<{ sha512: string; sha256: string; size: number }> {
  return await new Promise((resolvePromise, rejectPromise) => {
    const sha512 = createHash("sha512");
    const sha256 = createHash("sha256");
    let size = 0;
    const stream = createReadStream(filePath);
    stream.on("data", (chunk) => {
      const buffer = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      sha512.update(buffer);
      sha256.update(buffer);
      size += buffer.length;
    });
    stream.on("end", () => {
      resolvePromise({
        sha512: sha512.digest("base64"),
        sha256: sha256.digest("hex"),
        size,
      });
    });
    stream.on("error", rejectPromise);
  });
}

function verifyMagicHeader(
  filePath: string,
  fileName: string,
  expectedMagic: Buffer,
  formatLabel: string,
): void {
  const header = readHeaderBytes(filePath, expectedMagic.length);
  if (header.length < expectedMagic.length || !header.equals(expectedMagic)) {
    throw new UpdateManifestGenerationError(
      "corrupt_artifact",
      `Release artifact ${fileName} does not have a valid ${formatLabel} header.`,
    );
  }
}

function verifyGzipBlockmap(
  blockmapPath: string,
  blockmapName: string,
  expectedArchiveSize: number,
): void {
  readRegularNonEmptyFileSize(blockmapPath, blockmapName);
  let decompressed: Buffer;
  try {
    decompressed = gunzipSync(readFileSync(blockmapPath));
  } catch {
    throw new UpdateManifestGenerationError(
      "corrupt_artifact",
      `Blockmap ${blockmapName} is not valid gzip data.`,
    );
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(decompressed.toString("utf8"));
  } catch {
    throw new UpdateManifestGenerationError(
      "corrupt_artifact",
      `Blockmap ${blockmapName} does not contain valid JSON.`,
    );
  }

  const parsed = blockMapSchema.safeParse(parsedJson);
  if (!parsed.success) {
    throw new UpdateManifestGenerationError(
      "corrupt_artifact",
      `Blockmap ${blockmapName} does not match electron-builder blockmap v2 schema.`,
    );
  }

  const primaryFile = parsed.data.files[0];
  if (!primaryFile) {
    throw new UpdateManifestGenerationError(
      "corrupt_artifact",
      `Blockmap ${blockmapName} contains no file entries.`,
    );
  }
  const blockmapTotalSize = primaryFile.sizes.reduce((sum, chunkSize) => sum + chunkSize, 0);
  if (blockmapTotalSize !== expectedArchiveSize) {
    throw new UpdateManifestGenerationError(
      "corrupt_artifact",
      `Blockmap ${blockmapName} total chunk size (${blockmapTotalSize}) does not match archive size (${expectedArchiveSize}).`,
    );
  }
}

function readEmbeddedAppImageBlockMapSize(filePath: string, fileSize: number): number | undefined {
  if (fileSize <= 8) return undefined;
  const fd = openSync(filePath, "r");
  try {
    const trailer = Buffer.alloc(4);
    const trailerBytes = readSync(fd, trailer, 0, 4, fileSize - 4);
    if (trailerBytes !== 4) return undefined;
    const candidateSize = trailer.readUInt32BE(0);
    if (
      candidateSize <= 0 ||
      candidateSize > fileSize - 4 ||
      candidateSize > MAX_EMBEDDED_BLOCKMAP_BYTES
    ) {
      return undefined;
    }
    const compressed = Buffer.alloc(candidateSize);
    const readBytes = readSync(fd, compressed, 0, candidateSize, fileSize - 4 - candidateSize);
    if (readBytes !== candidateSize) return undefined;
    const inflated = inflateRawSync(compressed);
    const parsedJson: unknown = JSON.parse(inflated.toString("utf8"));
    const parsed = blockMapSchema.safeParse(parsedJson);
    if (!parsed.success) return undefined;
    return candidateSize;
  } catch {
    // AppImage fixtures or non-differential images may omit an embedded blockmap trailer.
    return undefined;
  } finally {
    closeSync(fd);
  }
}

function parseChecksumsFile(checksumsPath: string): Map<string, string> {
  if (!existsSync(checksumsPath)) {
    throw new UpdateManifestGenerationError(
      "invalid_options",
      `Checksums file does not exist: ${checksumsPath}`,
    );
  }
  const content = readFileSync(checksumsPath, "utf8");
  const checksums = new Map<string, string>();
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    const match = SHA256_LINE_RE.exec(line);
    if (!match || !match[1] || !match[2]) {
      throw new UpdateManifestGenerationError(
        "corrupt_artifact",
        `Invalid checksum entry in ${checksumsPath}: ${line}`,
      );
    }
    checksums.set(match[2], match[1].toLowerCase());
  }
  return checksums;
}

function verifyArtifactsDirectoryFilenames(artifactsDir: string, version: string): void {
  if (!existsSync(artifactsDir) || !statSync(artifactsDir).isDirectory()) {
    throw new UpdateManifestGenerationError(
      "invalid_options",
      `Artifacts directory does not exist: ${artifactsDir}`,
    );
  }
  const entries = readdirSync(artifactsDir);
  for (const entry of entries) {
    if (!entry.startsWith("Sigo-")) continue;
    const match = SIGO_ARTIFACT_RE.exec(entry);
    if (!match || match[1] !== version) {
      throw new UpdateManifestGenerationError(
        "filename_mismatch",
        `Artifact ${entry} does not match expected release version ${version}.`,
      );
    }
    const fullPath = join(artifactsDir, entry);
    const stats = statSync(fullPath);
    if (!stats.isFile() || stats.size <= 0) {
      throw new UpdateManifestGenerationError(
        "corrupt_artifact",
        `Release artifact ${entry} must be a non-empty regular file.`,
      );
    }
  }
}

async function inspectArtifact(
  artifactsDir: string,
  fileName: string,
  expectedMagic: Buffer,
  formatLabel: string,
  expectedChecksums: Map<string, string> | undefined,
  options?: { detectEmbeddedBlockMap?: boolean },
): Promise<GeneratedArtifactDigest> {
  const filePath = join(artifactsDir, fileName);
  const size = readRegularNonEmptyFileSize(filePath, fileName);
  verifyMagicHeader(filePath, fileName, expectedMagic, formatLabel);
  const digests = await computeFileDigests(filePath);
  if (digests.size !== size) {
    throw new UpdateManifestGenerationError(
      "corrupt_artifact",
      `Release artifact ${fileName} changed size during hashing.`,
    );
  }
  const expectedSha256 = expectedChecksums?.get(fileName);
  if (expectedSha256 !== undefined && expectedSha256 !== digests.sha256) {
    throw new UpdateManifestGenerationError(
      "checksum_mismatch",
      `SHA-256 digest mismatch for ${fileName}: expected ${expectedSha256}, got ${digests.sha256}.`,
    );
  }
  const blockMapSize = options?.detectEmbeddedBlockMap
    ? readEmbeddedAppImageBlockMapSize(filePath, digests.size)
    : undefined;
  return {
    fileName,
    sha512: digests.sha512,
    sha256: digests.sha256,
    size: digests.size,
    ...(blockMapSize !== undefined && { blockMapSize }),
  };
}

function toYamlFileEntry(artifact: GeneratedArtifactDigest): ElectronUpdaterFileEntry {
  return {
    url: artifact.fileName,
    sha512: artifact.sha512,
    size: artifact.size,
    ...(artifact.blockMapSize !== undefined && { blockMapSize: artifact.blockMapSize }),
  };
}

interface BuildManifestOptions {
  readonly version: string;
  readonly publishedAt: string;
  readonly releaseNotesUrl: string;
  readonly minimumVersion?: string;
  readonly platformDownloadUrls?: Partial<Record<UpdatePlatformKey, string>>;
  readonly platformModes?: Partial<Record<UpdatePlatformKey, UpdatePlatformMode>>;
}

function buildManifest(options: BuildManifestOptions): UpdateManifest {
  const platformPolicy = (key: UpdatePlatformKey) => ({
    mode: options.platformModes?.[key] ?? DEFAULT_PLATFORM_MODES[key],
    downloadUrl: options.platformDownloadUrls?.[key] ?? options.releaseNotesUrl,
  });

  const candidate = {
    schemaVersion: 1 as const,
    channel: UPDATE_CHANNEL,
    version: options.version,
    publishedAt: options.publishedAt,
    paused: false,
    ...(options.minimumVersion !== undefined && { minimumVersion: options.minimumVersion }),
    releaseNotesUrl: options.releaseNotesUrl,
    feedPath: `releases/v${options.version}/`,
    platforms: {
      "darwin-arm64": platformPolicy("darwin-arm64"),
      "darwin-x64": platformPolicy("darwin-x64"),
      "linux-x64": platformPolicy("linux-x64"),
      "linux-arm64": platformPolicy("linux-arm64"),
      "win32-x64": platformPolicy("win32-x64"),
    },
  };

  const parsed = updateManifestSchema.safeParse(candidate);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]?.message ?? "Manifest failed schema validation.";
    throw new UpdateManifestGenerationError("invalid_manifest", issue);
  }
  return parsed.data;
}

function validateGenerateOptions(options: GenerateUpdateManifestsOptions): {
  publishedAt: string;
  releaseNotesUrl: string;
} {
  if (!semverSchema.safeParse(options.version).success) {
    throw new UpdateManifestGenerationError(
      "invalid_version",
      `Invalid release version "${options.version}". Expected strict three-part semver greater than 0.0.0.`,
    );
  }

  if (options.minimumVersion !== undefined) {
    if (!semverSchema.safeParse(options.minimumVersion).success) {
      throw new UpdateManifestGenerationError(
        "invalid_options",
        `Invalid minimumVersion "${options.minimumVersion}". Expected strict three-part semver greater than 0.0.0.`,
      );
    }
    if (compareSemver(options.minimumVersion, options.version) > 0) {
      throw new UpdateManifestGenerationError(
        "invalid_options",
        `minimumVersion (${options.minimumVersion}) cannot exceed version (${options.version}).`,
      );
    }
  }

  const publishedAt = options.publishedAt ?? new Date().toISOString();
  if (!PUBLISHED_AT_SCHEMA.safeParse(publishedAt).success) {
    throw new UpdateManifestGenerationError(
      "invalid_options",
      `Invalid publishedAt timestamp "${publishedAt}". Expected ISO-8601 datetime with offset.`,
    );
  }

  const releaseNotesUrl = options.releaseNotesUrl ?? defaultReleaseNotesUrl(options.version);
  if (!releaseUrlSchema.safeParse(releaseNotesUrl).success) {
    throw new UpdateManifestGenerationError(
      "invalid_options",
      `Invalid releaseNotesUrl "${releaseNotesUrl}". Expected an allowed https release URL.`,
    );
  }

  if (options.platformDownloadUrls) {
    for (const key of UPDATE_PLATFORM_KEYS) {
      const override = options.platformDownloadUrls[key];
      if (override !== undefined && !releaseUrlSchema.safeParse(override).success) {
        throw new UpdateManifestGenerationError(
          "invalid_options",
          `Invalid downloadUrl for ${key}: "${override}".`,
        );
      }
    }
  }

  return { publishedAt, releaseNotesUrl };
}

function writeManifestOutputs(params: {
  outputDir: string;
  channelManifestPath?: string;
  manifest: UpdateManifest;
  latestMacYml: string;
  latestLinuxYml: string;
  latestLinuxArm64Yml: string;
}): GenerateUpdateManifestsResult["files"] {
  const [latestMacFile, latestLinuxFile, latestLinuxArm64File] = RELEASE_CHANNEL_YML_FILES;
  mkdirSync(params.outputDir, { recursive: true });
  const latestMacYmlPath = join(params.outputDir, latestMacFile);
  const latestLinuxYmlPath = join(params.outputDir, latestLinuxFile);
  const latestLinuxArm64YmlPath = join(params.outputDir, latestLinuxArm64File);
  const manifestJsonPath = join(params.outputDir, "manifest.json");
  const manifestContent = `${JSON.stringify(params.manifest, null, 2)}\n`;

  writeFileSync(latestMacYmlPath, params.latestMacYml, "utf8");
  writeFileSync(latestLinuxYmlPath, params.latestLinuxYml, "utf8");
  writeFileSync(latestLinuxArm64YmlPath, params.latestLinuxArm64Yml, "utf8");
  writeFileSync(manifestJsonPath, manifestContent, "utf8");

  let channelManifestJsonPath: string | undefined;
  if (params.channelManifestPath !== undefined) {
    channelManifestJsonPath = resolve(params.channelManifestPath);
    mkdirSync(dirname(channelManifestJsonPath), { recursive: true });
    writeFileSync(channelManifestJsonPath, manifestContent, "utf8");
  }

  return {
    manifestJson: manifestJsonPath,
    ...(channelManifestJsonPath !== undefined && {
      channelManifestJson: channelManifestJsonPath,
    }),
    latestMacYml: latestMacYmlPath,
    latestLinuxYml: latestLinuxYmlPath,
    latestLinuxArm64Yml: latestLinuxArm64YmlPath,
  };
}

export async function generateUpdateManifests(
  options: GenerateUpdateManifestsOptions,
): Promise<GenerateUpdateManifestsResult> {
  const { publishedAt, releaseNotesUrl } = validateGenerateOptions(options);
  const artifactsDir = resolve(options.artifactsDir);
  const outputDir = resolve(options.outputDir ?? artifactsDir);
  verifyArtifactsDirectoryFilenames(artifactsDir, options.version);

  const expectedChecksums =
    options.checksumsFile !== undefined
      ? parseChecksumsFile(resolve(options.checksumsFile))
      : undefined;

  const artifactNames = releaseArtifactNames(options.version);
  const [macArm64Zip, macX64Zip, linuxX64AppImage, linuxArm64AppImage] = await Promise.all([
    inspectArtifact(
      artifactsDir,
      artifactNames.macArm64Zip,
      ZIP_LOCAL_HEADER_MAGIC,
      "ZIP",
      expectedChecksums,
    ),
    inspectArtifact(
      artifactsDir,
      artifactNames.macX64Zip,
      ZIP_LOCAL_HEADER_MAGIC,
      "ZIP",
      expectedChecksums,
    ),
    inspectArtifact(
      artifactsDir,
      artifactNames.linuxX64AppImage,
      ELF_HEADER_MAGIC,
      "ELF AppImage",
      expectedChecksums,
      { detectEmbeddedBlockMap: true },
    ),
    inspectArtifact(
      artifactsDir,
      artifactNames.linuxArm64AppImage,
      ELF_HEADER_MAGIC,
      "ELF AppImage",
      expectedChecksums,
      { detectEmbeddedBlockMap: true },
    ),
  ]);

  verifyGzipBlockmap(
    join(artifactsDir, artifactNames.macArm64Blockmap),
    artifactNames.macArm64Blockmap,
    macArm64Zip.size,
  );
  verifyGzipBlockmap(
    join(artifactsDir, artifactNames.macX64Blockmap),
    artifactNames.macX64Blockmap,
    macX64Zip.size,
  );

  const manifest = buildManifest({
    version: options.version,
    publishedAt,
    releaseNotesUrl,
    ...(options.minimumVersion !== undefined && { minimumVersion: options.minimumVersion }),
    ...(options.platformDownloadUrls !== undefined && {
      platformDownloadUrls: options.platformDownloadUrls,
    }),
    ...(options.platformModes !== undefined && { platformModes: options.platformModes }),
  });

  // Order x64 before arm64 to match electron-builder's Arch enum sort order in latest-mac.yml.
  const latestMacYml = renderElectronUpdaterYaml({
    version: options.version,
    files: [toYamlFileEntry(macX64Zip), toYamlFileEntry(macArm64Zip)],
    releaseDate: publishedAt,
  });
  const latestLinuxYml = renderElectronUpdaterYaml({
    version: options.version,
    files: [toYamlFileEntry(linuxX64AppImage)],
    releaseDate: publishedAt,
  });
  const latestLinuxArm64Yml = renderElectronUpdaterYaml({
    version: options.version,
    files: [toYamlFileEntry(linuxArm64AppImage)],
    releaseDate: publishedAt,
  });

  const files = writeManifestOutputs({
    outputDir,
    ...(options.channelManifestPath !== undefined && {
      channelManifestPath: options.channelManifestPath,
    }),
    manifest,
    latestMacYml,
    latestLinuxYml,
    latestLinuxArm64Yml,
  });

  return {
    manifest,
    latestMacYml,
    latestLinuxYml,
    latestLinuxArm64Yml,
    files,
    artifacts: {
      macArm64Zip,
      macX64Zip,
      linuxX64AppImage,
      linuxArm64AppImage,
    },
  };
}

export function parseCliArgs(argv: readonly string[]): GenerateUpdateManifestsOptions {
  let version: string | undefined;
  let artifactsDir: string | undefined;
  let outputDir: string | undefined;
  let channelManifestPath: string | undefined;
  let publishedAt: string | undefined;
  let minimumVersion: string | undefined;
  let releaseNotesUrl: string | undefined;
  let checksumsFile: string | undefined;

  const takeValue = (flag: string, index: number): string => {
    const value = argv[index + 1];
    if (value === undefined || value.startsWith("--")) {
      throw new UpdateManifestGenerationError("invalid_options", `Missing value for flag ${flag}.`);
    }
    return value;
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    switch (arg) {
      case "--version":
        version = takeValue(arg, index);
        index += 1;
        break;
      case "--artifacts-dir":
        artifactsDir = takeValue(arg, index);
        index += 1;
        break;
      case "--output-dir":
        outputDir = takeValue(arg, index);
        index += 1;
        break;
      case "--channel-manifest":
        channelManifestPath = takeValue(arg, index);
        index += 1;
        break;
      case "--published-at":
        publishedAt = takeValue(arg, index);
        index += 1;
        break;
      case "--minimum-version":
        minimumVersion = takeValue(arg, index);
        index += 1;
        break;
      case "--release-notes-url":
        releaseNotesUrl = takeValue(arg, index);
        index += 1;
        break;
      case "--checksums":
        checksumsFile = takeValue(arg, index);
        index += 1;
        break;
      default:
        throw new UpdateManifestGenerationError(
          "invalid_options",
          `Unknown CLI argument: ${arg ?? ""}`,
        );
    }
  }

  if (version === undefined) {
    throw new UpdateManifestGenerationError("invalid_options", "Missing required flag --version.");
  }
  if (artifactsDir === undefined) {
    throw new UpdateManifestGenerationError(
      "invalid_options",
      "Missing required flag --artifacts-dir.",
    );
  }

  return {
    version,
    artifactsDir,
    ...(outputDir !== undefined && { outputDir }),
    ...(channelManifestPath !== undefined && { channelManifestPath }),
    ...(publishedAt !== undefined && { publishedAt }),
    ...(minimumVersion !== undefined && { minimumVersion }),
    ...(releaseNotesUrl !== undefined && { releaseNotesUrl }),
    ...(checksumsFile !== undefined && { checksumsFile }),
  };
}

function isDirectEntrypoint(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

async function runCli(): Promise<void> {
  try {
    const options = parseCliArgs(process.argv.slice(2));
    const result = await generateUpdateManifests(options);
    process.stdout.write(
      `Generated update manifests for v${result.manifest.version} in ${dirname(result.files.manifestJson)}\n`,
    );
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`Error: ${message}\n`);
    process.exitCode = 1;
  }
}

if (isDirectEntrypoint()) {
  await runCli();
}
