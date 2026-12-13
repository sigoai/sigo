import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { z } from "zod";

import {
  compareSemver,
  defaultReleaseNotesUrl,
  RELEASE_CHANNEL_YML_FILES,
  releaseUrlSchema,
  semverSchema,
  UPDATE_CHANNEL,
  UPDATE_PLATFORM_KEYS,
  updateManifestSchema,
  type UpdateManifest,
  type UpdatePlatformKey,
  type UpdatePlatformMode,
} from "../src/update-manifest.ts";
import type { GeneratedArtifactDigest } from "./generate-update-manifests-artifacts.ts";
import { UpdateManifestGenerationError } from "./generate-update-manifests-error.ts";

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

const DEFAULT_PLATFORM_MODES: Record<UpdatePlatformKey, UpdatePlatformMode> = {
  "darwin-arm64": "auto",
  "darwin-x64": "auto",
  "linux-x64": "auto",
  "linux-arm64": "auto",
  "win32-x64": "manual",
};

const PUBLISHED_AT_SCHEMA = z.iso.datetime({ offset: true });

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

export function toYamlFileEntry(artifact: GeneratedArtifactDigest): ElectronUpdaterFileEntry {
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

export function buildManifest(options: BuildManifestOptions): UpdateManifest {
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

export interface GenerateOptionsInput {
  readonly version: string;
  readonly minimumVersion?: string;
  readonly publishedAt?: string;
  readonly releaseNotesUrl?: string;
  readonly platformDownloadUrls?: Partial<Record<UpdatePlatformKey, string>>;
}

export function validateGenerateOptions(options: GenerateOptionsInput): {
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

export interface GeneratedManifestFiles {
  manifestJson: string;
  channelManifestJson?: string;
  latestMacYml: string;
  latestLinuxYml: string;
  latestLinuxArm64Yml: string;
}

export function writeManifestOutputs(params: {
  outputDir: string;
  channelManifestPath?: string;
  manifest: UpdateManifest;
  latestMacYml: string;
  latestLinuxYml: string;
  latestLinuxArm64Yml: string;
}): GeneratedManifestFiles {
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
