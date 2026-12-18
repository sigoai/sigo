#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  releaseArtifactNames,
  type UpdateManifest,
  type UpdatePlatformKey,
  type UpdatePlatformMode,
} from "../src/update-manifest.ts";
import {
  ELF_HEADER_MAGIC,
  inspectArtifact,
  parseChecksumsFile,
  verifyArtifactsDirectoryFilenames,
  verifyGzipBlockmap,
  ZIP_LOCAL_HEADER_MAGIC,
  type GeneratedArtifactDigest,
} from "./generate-update-manifests-artifacts.ts";
import { UpdateManifestGenerationError } from "./generate-update-manifests-error.ts";
import {
  buildManifest,
  renderElectronUpdaterYaml,
  toYamlFileEntry,
  validateGenerateOptions,
  writeManifestOutputs,
  type GeneratedManifestFiles,
} from "./generate-update-manifests-manifest.ts";

export type { GeneratedArtifactDigest } from "./generate-update-manifests-artifacts.ts";
export type {
  ElectronUpdaterFileEntry,
  ElectronUpdaterYamlInfo,
} from "./generate-update-manifests-manifest.ts";
export {
  UpdateManifestGenerationError,
  type UpdateManifestGenerationErrorCode,
} from "./generate-update-manifests-error.ts";
export { renderElectronUpdaterYaml } from "./generate-update-manifests-manifest.ts";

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
  files: GeneratedManifestFiles;
  artifacts: {
    macArm64Zip: GeneratedArtifactDigest;
    macX64Zip: GeneratedArtifactDigest;
    linuxX64AppImage: GeneratedArtifactDigest;
    linuxArm64AppImage: GeneratedArtifactDigest;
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
