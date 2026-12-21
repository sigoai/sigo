/**
 * Signed NSH Desktop update feed generator & Cloudflare R2 publisher (ADR-0087 section 7).
 *
 * Supports pausing a release by uploading immutable versioned artifacts without advancing
 * `nsh/stable/latest.json`, and updating `nsh/stable/minimum-version.json` independently.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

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

export interface StageNshUpdateOptions {
  readonly version: string;
  readonly archivePath: string;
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

  // Fail closed before any upload: verify Ed25519 signature, schema, and archive digest.
  const manifest = verifyNshManifestBytes(manifestBytes, signatureText, options.publicKeyPin);
  if (manifest.version !== version) {
    throw new Error(
      `Manifest version ${manifest.version} does not match release version ${version}.`,
    );
  }
  const actualSha = createHash("sha256").update(archiveBytes).digest("hex");
  const asset = manifest.platforms[NSH_MACOS_ARM64_PLATFORM];
  if (asset.sha256 !== actualSha || asset.size !== archiveBytes.byteLength) {
    throw new Error("Archive SHA-256 or byte size does not match signed latest.json.");
  }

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

function argValue(args: readonly string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  if (index === -1 || index + 1 >= args.length) return undefined;
  return args[index + 1];
}

async function main(argv: readonly string[]): Promise<number> {
  const [command, ...rest] = argv;
  if (command === "stage") {
    const version = argValue(rest, "--version");
    const archivePath = argValue(rest, "--archive");
    const outputDir = argValue(rest, "--out");
    const signingKey = process.env["SIGO_DESKTOP_UPDATE_SIGNING_KEY"]?.trim();
    if (!version || !archivePath || !outputDir || !signingKey) {
      console.error(
        "Usage: SIGO_DESKTOP_UPDATE_SIGNING_KEY=... node publish-nsh-update.ts stage --version <X.Y.Z> --archive <path> --out <dir>",
      );
      return 2;
    }
    const baseUrl = argValue(rest, "--base-url");
    const notes = argValue(rest, "--notes");
    const staged = stageNshUpdateArtifacts({
      version,
      archivePath,
      outputDir,
      signingKeyPkcs8Base64: signingKey,
      ...(baseUrl ? { baseUrl } : {}),
      ...(notes ? { notes } : {}),
    });
    console.log(`Staged signed NSH update manifest v${staged.version}: ${staged.manifestPath}`);
    return 0;
  }

  if (command === "publish") {
    const version = argValue(rest, "--version");
    const archivePath = argValue(rest, "--archive");
    const manifestPath = argValue(rest, "--manifest");
    const signaturePath = argValue(rest, "--signature");
    const publicKeyPin =
      argValue(rest, "--public-key") ?? process.env["SIGO_DESKTOP_UPDATE_PUBLIC_KEY"]?.trim();
    const advanceFeed = !rest.includes("--pause");
    const dryRun = rest.includes("--dry-run");
    if (!version || !archivePath || !manifestPath || !signaturePath || !publicKeyPin) {
      console.error(
        "Usage: node publish-nsh-update.ts publish --version <X.Y.Z> --archive <path> --manifest <path> --signature <path> --public-key <pin> [--pause] [--dry-run]",
      );
      return 2;
    }
    const transport = createR2TransportFromEnv();
    const result = await publishNshRelease({
      transport,
      version,
      archivePath,
      manifestPath,
      signaturePath,
      publicKeyPin,
      advanceFeed,
      requireCurrentOrNewer: rest.includes("--require-current-or-newer"),
      dryRun,
    });
    console.log(JSON.stringify(result, null, 2));
    return 0;
  }

  if (command === "set-minimum-version") {
    const minimumVersion = argValue(rest, "--minimum-version");
    const downloadUrl = argValue(rest, "--download-url");
    const ttlDays = Number(argValue(rest, "--ttl-days") ?? "90");
    const signingKey = process.env["SIGO_DESKTOP_UPDATE_SIGNING_KEY"]?.trim();
    if (
      !minimumVersion ||
      !downloadUrl ||
      !signingKey ||
      !Number.isFinite(ttlDays) ||
      ttlDays < 1
    ) {
      console.error(
        "Usage: SIGO_DESKTOP_UPDATE_SIGNING_KEY=... node publish-nsh-update.ts set-minimum-version --minimum-version <X.Y.Z> --download-url <url> [--ttl-days 90] [--dry-run]",
      );
      return 2;
    }
    const now = Date.now();
    const publishedAt = formatCanonicalUtcTimestamp(now);
    const expiresAt = formatCanonicalUtcTimestamp(now + ttlDays * 86_400_000);
    const transport = createR2TransportFromEnv();
    const result = await publishMinimumVersion({
      transport,
      policy: {
        schemaVersion: 1,
        channel: "stable",
        minimumVersion,
        publishedAt,
        expiresAt,
        downloadUrl,
      },
      signingKeyPkcs8Base64: signingKey,
      dryRun: rest.includes("--dry-run"),
    });
    console.log(JSON.stringify(result, null, 2));
    return 0;
  }

  console.error("Usage: node publish-nsh-update.ts <stage|publish|set-minimum-version> [...]");
  return 2;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
