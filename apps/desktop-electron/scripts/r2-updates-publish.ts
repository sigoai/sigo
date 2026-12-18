import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import {
  IMMUTABLE_CACHE_CONTROL,
  MANIFEST_CACHE_CONTROL,
  MANIFEST_PATH,
  requiredReleaseArtifacts,
  requiredReleaseFiles,
  semverSchema,
  updateManifestSchema,
  type UpdateManifest,
} from "../src/update-manifest.ts";
import type { R2Transport } from "./r2-s3-transport.ts";
import {
  contentTypeForKey,
  parseManifestJson,
  resolveLocalPublishSources,
  serializeManifest,
  verifyUploadedObject,
} from "./r2-updates-manifest.ts";

export interface PublishReleaseOptions {
  readonly transport: R2Transport;
  readonly dir: string;
  readonly manifestPath?: string;
  readonly dryRun?: boolean;
}

export interface PublishReleaseResult {
  readonly version: string;
  readonly dryRun: boolean;
  readonly uploadedImmutableKeys: readonly string[];
  readonly manifestKey: string;
}

export interface PauseChannelOptions {
  readonly transport: R2Transport;
  readonly dryRun?: boolean;
}

export interface PauseChannelResult {
  readonly dryRun: boolean;
  readonly manifestKey: string;
  readonly manifest: UpdateManifest;
}

export interface RollbackChannelOptions {
  readonly transport: R2Transport;
  readonly version: string;
  readonly dryRun?: boolean;
}

export interface RollbackChannelResult {
  readonly version: string;
  readonly dryRun: boolean;
  readonly verifiedKeys: readonly string[];
  readonly manifestKey: string;
  readonly manifest: UpdateManifest;
}

export async function publishRelease(
  options: PublishReleaseOptions,
): Promise<PublishReleaseResult> {
  const { manifest, releaseDir } = resolveLocalPublishSources(options.dir, options.manifestPath);
  const dryRun = options.dryRun === true;
  const manifestBytes = serializeManifest(manifest);
  const prefix = `releases/v${manifest.version}/`;

  const immutableObjects: Array<{ key: string; body: Uint8Array; contentType: string }> = [];

  for (const filename of requiredReleaseArtifacts(manifest.version)) {
    const localPath = join(releaseDir, filename);
    if (!existsSync(localPath)) {
      throw new Error(`Missing required release artifact: ${localPath}`);
    }
    const stat = statSync(localPath);
    if (!stat.isFile() || stat.size === 0) {
      throw new Error(`Release artifact must be a non-empty regular file: ${localPath}`);
    }
    const key = `${prefix}${filename}`;
    immutableObjects.push({
      key,
      body: new Uint8Array(readFileSync(localPath)),
      contentType: contentTypeForKey(key),
    });
  }

  const localVersionedManifest = join(releaseDir, "manifest.json");
  if (existsSync(localVersionedManifest)) {
    const versioned = parseManifestJson(
      readFileSync(localVersionedManifest, "utf8"),
      localVersionedManifest,
    );
    if (JSON.stringify(versioned) !== JSON.stringify(manifest)) {
      throw new Error(
        `Versioned manifest mismatch between ${localVersionedManifest} and channel manifest.`,
      );
    }
  }

  const versionedManifestKey = `${prefix}manifest.json`;
  immutableObjects.push({
    key: versionedManifestKey,
    body: manifestBytes,
    contentType: contentTypeForKey(versionedManifestKey),
  });

  if (dryRun) {
    return {
      version: manifest.version,
      dryRun: true,
      uploadedImmutableKeys: immutableObjects.map((item) => item.key),
      manifestKey: MANIFEST_PATH,
    };
  }

  // Phase 1: Upload and verify every immutable release object before flipping stable/manifest.json.
  for (const item of immutableObjects) {
    await options.transport.putObject({
      key: item.key,
      body: item.body,
      cacheControl: IMMUTABLE_CACHE_CONTROL,
      contentType: item.contentType,
    });
    await verifyUploadedObject(options.transport, item.key, item.body.byteLength);
  }

  // Phase 2: Atomically overwrite stable/manifest.json with short 60s revalidation cache.
  await options.transport.putObject({
    key: MANIFEST_PATH,
    body: manifestBytes,
    cacheControl: MANIFEST_CACHE_CONTROL,
    contentType: contentTypeForKey(MANIFEST_PATH),
  });
  await verifyUploadedObject(options.transport, MANIFEST_PATH, manifestBytes.byteLength);

  return {
    version: manifest.version,
    dryRun: false,
    uploadedImmutableKeys: immutableObjects.map((item) => item.key),
    manifestKey: MANIFEST_PATH,
  };
}

export async function pauseChannel(options: PauseChannelOptions): Promise<PauseChannelResult> {
  const dryRun = options.dryRun === true;
  const current = await options.transport.getObject(MANIFEST_PATH);
  if (!current) {
    throw new Error(`Manifest not found at ${MANIFEST_PATH}.`);
  }

  const manifest = parseManifestJson(new TextDecoder().decode(current.body), MANIFEST_PATH);
  const paused = updateManifestSchema.parse({
    ...manifest,
    paused: true,
  });

  if (!dryRun) {
    const bytes = serializeManifest(paused);
    await options.transport.putObject({
      key: MANIFEST_PATH,
      body: bytes,
      cacheControl: MANIFEST_CACHE_CONTROL,
      contentType: contentTypeForKey(MANIFEST_PATH),
    });
    await verifyUploadedObject(options.transport, MANIFEST_PATH, bytes.byteLength);
  }

  return {
    dryRun,
    manifestKey: MANIFEST_PATH,
    manifest: paused,
  };
}

export async function rollbackChannel(
  options: RollbackChannelOptions,
): Promise<RollbackChannelResult> {
  const parsedVersion = semverSchema.safeParse(options.version);
  if (!parsedVersion.success) {
    throw new Error(`Invalid rollback version: ${options.version}`);
  }
  const version = parsedVersion.data;
  const dryRun = options.dryRun === true;
  const prefix = `releases/v${version}/`;
  const requiredKeys = requiredReleaseFiles(version).map((file) => `${prefix}${file}`);

  const missingOrEmpty: string[] = [];
  for (const key of requiredKeys) {
    const meta = await options.transport.headObject(key);
    if (!meta || meta.contentLength <= 0) {
      missingOrEmpty.push(key);
    }
  }
  if (missingOrEmpty.length > 0) {
    throw new Error(
      `Missing or empty release objects for rollback to ${version}: ${missingOrEmpty.join(", ")}`,
    );
  }

  const versionedManifestKey = `${prefix}manifest.json`;
  const rawManifest = await options.transport.getObject(versionedManifestKey);
  if (!rawManifest) {
    throw new Error(`Missing release manifest for rollback: ${versionedManifestKey}`);
  }

  const historicalManifest = parseManifestJson(
    new TextDecoder().decode(rawManifest.body),
    versionedManifestKey,
  );
  if (historicalManifest.version !== version) {
    throw new Error(
      `Manifest version ${historicalManifest.version} at ${versionedManifestKey} does not match requested rollback version ${version}.`,
    );
  }

  const rolledBack = updateManifestSchema.parse({
    ...historicalManifest,
    paused: false,
  });

  if (!dryRun) {
    const bytes = serializeManifest(rolledBack);
    await options.transport.putObject({
      key: MANIFEST_PATH,
      body: bytes,
      cacheControl: MANIFEST_CACHE_CONTROL,
      contentType: contentTypeForKey(MANIFEST_PATH),
    });
    await verifyUploadedObject(options.transport, MANIFEST_PATH, bytes.byteLength);
  }

  return {
    version,
    dryRun,
    verifiedKeys: requiredKeys,
    manifestKey: MANIFEST_PATH,
    manifest: rolledBack,
  };
}
