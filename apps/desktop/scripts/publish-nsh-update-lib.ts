/**
 * Signed NSH Desktop update feed generator & Cloudflare R2 publisher (ADR-0087 section 7).
 *
 * Supports pausing a release by uploading immutable versioned artifacts without advancing
 * `nsh/stable/latest.json`, and updating `nsh/stable/minimum-version.json` independently.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

import {
  decodeEd25519PublicKeyPin,
  deriveEd25519PublicKeyBase64Url,
  desktopMinimumVersionSchema,
  formatCanonicalUtcTimestamp,
  NSH_DESKTOP_APP_ID,
  NSH_MACOS_ARM64_PLATFORM,
  NSH_UPDATER_SIGNATURE_CONTEXT,
  nshManifestSchema,
  nshPlatformAssetSchema,
  semverSchema,
  signedManifestEnvelopeSchema,
  signMinimumVersionPolicy,
  signNshManifestBytes,
  verifyMinimumVersionEnvelope,
  verifyNshManifestBytes,
  type DesktopMinimumVersion,
  type NshManifest,
  type SignedManifestEnvelope,
} from "./nsh-update-manifest.ts";
import { enforceDesktopIdleReleaseEvidence } from "./publish-nsh-idle-gate.ts";
import {
  createR2TransportFromEnv,
  DEFAULT_R2_BUCKET,
  type R2GetObjectResult,
  type R2ObjectMetadata,
  type R2PutObjectInput,
  type R2Transport,
} from "./r2-nsh-transport.ts";

export {
  createR2TransportFromEnv,
  decodeEd25519PublicKeyPin,
  DEFAULT_R2_BUCKET,
  deriveEd25519PublicKeyBase64Url,
  desktopMinimumVersionSchema,
  formatCanonicalUtcTimestamp,
  NSH_DESKTOP_APP_ID,
  NSH_MACOS_ARM64_PLATFORM,
  NSH_UPDATER_SIGNATURE_CONTEXT,
  nshManifestSchema,
  nshPlatformAssetSchema,
  semverSchema,
  signedManifestEnvelopeSchema,
  signMinimumVersionPolicy,
  signNshManifestBytes,
  verifyMinimumVersionEnvelope,
  verifyNshManifestBytes,
  type DesktopMinimumVersion,
  type NshManifest,
  type R2GetObjectResult,
  type R2ObjectMetadata,
  type R2PutObjectInput,
  type R2Transport,
  type SignedManifestEnvelope,
};

export const NSH_FEED_PREFIX = "nsh";
export const NSH_STABLE_MANIFEST_KEY = "nsh/stable/latest.json";
export const NSH_STABLE_SIGNATURE_KEY = "nsh/stable/latest.json.sig";
export const NSH_STABLE_MIN_VERSION_KEY = "nsh/stable/minimum-version.json";
export const IMMUTABLE_CACHE_CONTROL = "public, max-age=31536000, immutable";
export const FEED_CACHE_CONTROL = "public, max-age=60, must-revalidate";

/** The archive passed between jobs, so its own files cannot vouch for it: the build job must. */
function assertPackagedArchive(actualSha256: string, packagedSha256: string): void {
  if (actualSha256 !== packagedSha256) {
    throw new Error(
      `Archive SHA-256 ${actualSha256} does not match the package job digest ${packagedSha256}. Publish the archive that the package job built.`,
    );
  }
}

export interface StageNshUpdateOptions {
  readonly version: string;
  readonly archivePath: string;
  /** SHA-256 reported by the job that built and signed the archive. */
  readonly packagedArchiveSha256: string;
  readonly outputDir: string;
  readonly signingKeyPkcs8Base64: string;
  readonly notes?: string;
  readonly releaseNotesUrl?: string;
  readonly baseUrl?: string;
}

export interface StagedNshUpdate {
  readonly version: string;
  readonly archiveName: string;
  readonly archiveSha256: string;
  readonly archiveSize: number;
  readonly manifest: NshManifest;
  readonly manifestBytes: Uint8Array;
  readonly signatureBase64: string;
  readonly manifestPath: string;
  readonly signaturePath: string;
}

/**
 * Builds and signs `latest.json` + `latest.json.sig` for a verified complete-app arm64 `.tar.gz`.
 */
export function stageNshUpdateArtifacts(options: StageNshUpdateOptions): StagedNshUpdate {
  const version = semverSchema.parse(options.version);
  const archiveName = `Sigo-${version}-macos-aarch64.tar.gz`;
  if (!existsSync(options.archivePath)) {
    throw new Error(`Missing complete-app update archive: ${options.archivePath}`);
  }
  if (basename(options.archivePath) !== archiveName) {
    throw new Error(
      `Expected archive filename ${archiveName}, got ${basename(options.archivePath)}`,
    );
  }
  const stat = statSync(options.archivePath);
  if (!stat.isFile() || stat.size === 0) {
    throw new Error(`Archive must be a non-empty regular file: ${options.archivePath}`);
  }
  const archiveBytes = readFileSync(options.archivePath);
  const archiveSha256 = createHash("sha256").update(archiveBytes).digest("hex");
  assertPackagedArchive(archiveSha256, options.packagedArchiveSha256);
  const relativeAssetPath = `../releases/v${version}/${archiveName}`;
  const assetUrl = options.baseUrl
    ? `${options.baseUrl.replace(/\/+$/, "")}/nsh/releases/v${version}/${archiveName}`
    : relativeAssetPath;
  const releaseNotesUrl =
    options.releaseNotesUrl ?? `https://github.com/sigoai/sigo/releases/tag/desktop-v${version}`;

  const manifest: NshManifest = nshManifestSchema.parse({
    id: NSH_DESKTOP_APP_ID,
    version,
    ...(options.notes ? { notes: options.notes } : {}),
    releaseNotesUrl,
    platforms: {
      [NSH_MACOS_ARM64_PLATFORM]: {
        url: assetUrl,
        sha256: archiveSha256,
        size: stat.size,
      },
    },
  });

  const manifestBytes = new TextEncoder().encode(`${JSON.stringify(manifest, null, 2)}\n`);
  const signatureBase64 = signNshManifestBytes(manifestBytes, options.signingKeyPkcs8Base64);

  mkdirSync(options.outputDir, { recursive: true });
  const manifestPath = join(options.outputDir, "latest.json");
  const signaturePath = join(options.outputDir, "latest.json.sig");
  writeFileSync(manifestPath, manifestBytes);
  writeFileSync(signaturePath, `${signatureBase64}\n`, "utf8");

  return {
    version,
    archiveName,
    archiveSha256,
    archiveSize: stat.size,
    manifest,
    manifestBytes,
    signatureBase64,
    manifestPath,
    signaturePath,
  };
}

export interface PublishNshReleaseOptions {
  readonly transport: R2Transport;
  readonly version: string;
  readonly archivePath: string;
  /** SHA-256 reported by the job that built and signed the archive. */
  readonly packagedArchiveSha256: string;
  readonly manifestPath: string;
  readonly signaturePath: string;
  readonly publicKeyPin: string;
  /**
   * When `false` (paused release), uploads immutable versioned release artifacts without advancing
   * `nsh/stable/latest.json` (ADR-0087 section 7). Defaults to `true`.
   */
  readonly advanceFeed?: boolean;
  readonly requireCurrentOrNewer?: boolean;
  readonly dryRun?: boolean;
  readonly idleReleaseEvidencePath: string;
  readonly idleReleaseLimitsPolicyPath: string;
  readonly expectedCommit: string;
}

export interface PublishNshReleaseResult {
  readonly version: string;
  readonly advancedFeed: boolean;
  readonly dryRun: boolean;
  readonly uploadedImmutableKeys: readonly string[];
  readonly feedKeys: readonly string[];
}

async function verifyUploadedLength(
  transport: R2Transport,
  key: string,
  expectedLength: number,
): Promise<void> {
  const meta = await transport.headObject(key);
  if (!meta) {
    throw new Error(`R2 upload verification failed: missing key ${key}.`);
  }
  if (meta.contentLength !== expectedLength) {
    throw new Error(
      `R2 upload verification failed for ${key}: expected ${expectedLength} bytes, got ${meta.contentLength}.`,
    );
  }
}

/**
 * Two-phase R2 publisher:
 * - Phase 1 uploads immutable `nsh/releases/v<version>/{archive,latest.json,latest.json.sig}`.
 * - Phase 2 advances `nsh/stable/latest.json` + `.sig` ONLY when `advanceFeed !== false`.
 */
export async function publishNshRelease(
  options: PublishNshReleaseOptions,
): Promise<PublishNshReleaseResult> {
  const version = semverSchema.parse(options.version);
  const archiveName = `Sigo-${version}-macos-aarch64.tar.gz`;
  const archiveBytes = new Uint8Array(readFileSync(options.archivePath));
  const manifestBytes = new Uint8Array(readFileSync(options.manifestPath));
  const signatureBytes = new Uint8Array(readFileSync(options.signaturePath));
  const signatureText = new TextDecoder().decode(signatureBytes).trim();

  const actualSha = createHash("sha256").update(archiveBytes).digest("hex");
  assertPackagedArchive(actualSha, options.packagedArchiveSha256);

  // Fail closed before any upload: verify Ed25519 signature, schema, and archive digest.
  const manifest = verifyNshManifestBytes(manifestBytes, signatureText, options.publicKeyPin);
  if (manifest.version !== version) {
    throw new Error(
      `Manifest version ${manifest.version} does not match release version ${version}.`,
    );
  }
  const asset = manifest.platforms[NSH_MACOS_ARM64_PLATFORM];
  if (asset.sha256 !== actualSha || asset.size !== archiveBytes.byteLength) {
    throw new Error("Archive SHA-256 or byte size does not match signed latest.json.");
  }

  // Fail closed on missing, mismatched, noisy, incomplete, or regressing signed-candidate
  // idle/recovery evidence before any immutable release upload or feed advance (ADR-0093).
  enforceDesktopIdleReleaseEvidence({
    evidencePath: options.idleReleaseEvidencePath,
    limitsPolicyPath: options.idleReleaseLimitsPolicyPath,
    expectedCommit: options.expectedCommit,
    version,
    packageDigestSha256: actualSha,
  });

  const releasePrefix = `${NSH_FEED_PREFIX}/releases/v${version}/`;
  const immutableObjects: readonly R2PutObjectInput[] = [
    {
      key: `${releasePrefix}${archiveName}`,
      body: archiveBytes,
      cacheControl: IMMUTABLE_CACHE_CONTROL,
      contentType: "application/gzip",
    },
    {
      key: `${releasePrefix}latest.json`,
      body: manifestBytes,
      cacheControl: IMMUTABLE_CACHE_CONTROL,
      contentType: "application/json; charset=utf-8",
    },
    {
      key: `${releasePrefix}latest.json.sig`,
      body: signatureBytes,
      cacheControl: IMMUTABLE_CACHE_CONTROL,
      contentType: "text/plain; charset=utf-8",
    },
  ];

  const advanceFeed = options.advanceFeed !== false;
  const feedObjects: readonly R2PutObjectInput[] = advanceFeed
    ? [
        {
          key: NSH_STABLE_SIGNATURE_KEY,
          body: signatureBytes,
          cacheControl: FEED_CACHE_CONTROL,
          contentType: "text/plain; charset=utf-8",
        },
        {
          key: NSH_STABLE_MANIFEST_KEY,
          body: manifestBytes,
          cacheControl: FEED_CACHE_CONTROL,
          contentType: "application/json; charset=utf-8",
        },
      ]
    : [];

  const dryRun = options.dryRun === true;
  if (!dryRun) {
    if (options.requireCurrentOrNewer) {
      const current = await options.transport.getObject(NSH_STABLE_MANIFEST_KEY);
      if (current) {
        // Read from the authenticated R2 origin so retries can repair a partial stable write.
        const stable = nshManifestSchema.parse(JSON.parse(new TextDecoder().decode(current.body)));
        const wanted = version.split(".").map(BigInt);
        for (const [index, part] of stable.version.split(".").map(BigInt).entries()) {
          const next = wanted[index];
          if (next === undefined || part > next) {
            throw new Error(`Stable NSH version ${stable.version} is newer than ${version}.`);
          }
          if (part < next) break;
        }
      }
    }
    for (const obj of immutableObjects) {
      const existing = await options.transport.getObject(obj.key);
      if (existing) {
        if (!Buffer.from(existing.body).equals(obj.body)) {
          throw new Error(`Existing versioned object differs from the release: ${obj.key}.`);
        }
        continue;
      }
      await options.transport.putObject(obj);
      await verifyUploadedLength(options.transport, obj.key, obj.body.byteLength);
    }
    for (const obj of feedObjects) {
      await options.transport.putObject(obj);
      await verifyUploadedLength(options.transport, obj.key, obj.body.byteLength);
    }
  }

  return {
    version,
    advancedFeed: advanceFeed,
    dryRun,
    uploadedImmutableKeys: immutableObjects.map((item) => item.key),
    feedKeys: feedObjects.map((item) => item.key),
  };
}

export interface PublishMinimumVersionOptions {
  readonly transport: R2Transport;
  readonly policy: DesktopMinimumVersion;
  readonly signingKeyPkcs8Base64: string;
  readonly dryRun?: boolean;
}

export async function publishMinimumVersion(options: PublishMinimumVersionOptions): Promise<{
  readonly key: string;
  readonly envelope: SignedManifestEnvelope;
  readonly dryRun: boolean;
}> {
  const envelope = signMinimumVersionPolicy(options.policy, options.signingKeyPkcs8Base64);
  const body = new TextEncoder().encode(`${JSON.stringify(envelope, null, 2)}\n`);
  const dryRun = options.dryRun === true;
  if (!dryRun) {
    await options.transport.putObject({
      key: NSH_STABLE_MIN_VERSION_KEY,
      body,
      cacheControl: FEED_CACHE_CONTROL,
      contentType: "application/json; charset=utf-8",
    });
    await verifyUploadedLength(options.transport, NSH_STABLE_MIN_VERSION_KEY, body.byteLength);
  }
  return { key: NSH_STABLE_MIN_VERSION_KEY, envelope, dryRun };
}
