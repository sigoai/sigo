import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import {
  IMMUTABLE_CACHE_CONTROL,
  MANIFEST_CACHE_CONTROL,
  MANIFEST_PATH,
  semverSchema,
  updateManifestSchema,
  type UpdateManifest,
} from "../src/update-manifest.ts";
import {
  createS3R2Transport,
  DEFAULT_R2_BUCKET,
  resolveS3R2ConfigFromEnv,
  type R2GetObjectResult,
  type R2ObjectMetadata,
  type R2PutObjectInput,
  type R2Transport,
  type S3R2Config,
} from "./r2-s3-transport.ts";

export {
  createS3R2Transport,
  DEFAULT_R2_BUCKET,
  resolveS3R2ConfigFromEnv,
  type R2GetObjectResult,
  type R2ObjectMetadata,
  type R2PutObjectInput,
  type R2Transport,
  type S3R2Config,
};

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

export interface CliDeps {
  readonly transport?: R2Transport;
  readonly stdout?: (line: string) => void;
  readonly stderr?: (line: string) => void;
}

const USAGE = `Usage:
  node apps/desktop/scripts/r2-updates.ts publish --dir <path> [--manifest <path>] [--bucket <name>] [--dry-run]
  node apps/desktop/scripts/r2-updates.ts pause [--bucket <name>] [--dry-run]
  node apps/desktop/scripts/r2-updates.ts rollback <version> [--bucket <name>] [--dry-run]

Environment (for live R2 access):
  CLOUDFLARE_ACCOUNT_ID          Cloudflare account ID
  R2_UPDATES_ACCESS_KEY_ID       Bucket-scoped R2 S3 access key ID
  R2_UPDATES_SECRET_ACCESS_KEY   Bucket-scoped R2 S3 secret access key
  R2_UPDATES_SESSION_TOKEN       Optional temporary session token
  R2_UPDATES_BUCKET              Optional bucket name (default: ${DEFAULT_R2_BUCKET})
  R2_UPDATES_ENDPOINT            Optional custom https S3 endpoint`;

export function requiredReleaseArtifacts(version: string): readonly string[] {
  const parsed = semverSchema.safeParse(version);
  if (!parsed.success) {
    throw new Error(`Invalid release version: ${version}`);
  }
  return [
    "latest-mac.yml",
    "latest-linux.yml",
    "latest-linux-arm64.yml",
    `Sigo-${version}-mac-arm64.zip`,
    `Sigo-${version}-mac-arm64.zip.blockmap`,
    `Sigo-${version}-mac-x64.zip`,
    `Sigo-${version}-mac-x64.zip.blockmap`,
    `Sigo-${version}-linux-x64.AppImage`,
    `Sigo-${version}-linux-arm64.AppImage`,
  ];
}

export function requiredReleaseFiles(version: string): readonly string[] {
  return [...requiredReleaseArtifacts(version), "manifest.json"];
}

export function contentTypeForKey(key: string): string {
  if (key.endsWith(".json")) return "application/json; charset=utf-8";
  if (key.endsWith(".yml") || key.endsWith(".yaml")) return "text/yaml; charset=utf-8";
  if (key.endsWith(".zip")) return "application/zip";
  if (key.endsWith(".txt")) return "text/plain; charset=utf-8";
  return "application/octet-stream";
}

function serializeManifest(manifest: UpdateManifest): Uint8Array {
  return new TextEncoder().encode(`${JSON.stringify(manifest, null, 2)}\n`);
}

function parseManifestJson(raw: string, sourceLabel: string): UpdateManifest {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (error) {
    throw new Error(
      `Failed to parse JSON manifest at ${sourceLabel}: ${error instanceof Error ? error.message : "unknown parse error"}`,
      { cause: error },
    );
  }
  const parsed = updateManifestSchema.safeParse(json);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid update manifest at ${sourceLabel}: ${details}`);
  }
  return parsed.data;
}

function resolveLocalPublishSources(
  dir: string,
  explicitManifestPath?: string,
): { manifest: UpdateManifest; releaseDir: string } {
  const stagedManifestPath = join(dir, MANIFEST_PATH);
  const manifestPath =
    explicitManifestPath ??
    (existsSync(stagedManifestPath) ? stagedManifestPath : join(dir, "manifest.json"));

  if (!existsSync(manifestPath)) {
    throw new Error(`Manifest file not found: ${manifestPath}`);
  }

  const manifest = parseManifestJson(readFileSync(manifestPath, "utf8"), manifestPath);
  const stagedReleaseDir = join(dir, "releases", `v${manifest.version}`);
  const releaseDir = existsSync(stagedReleaseDir) ? stagedReleaseDir : dir;
  return { manifest, releaseDir };
}

async function verifyUploadedObject(
  transport: R2Transport,
  key: string,
  expectedLength: number,
): Promise<void> {
  const meta = await transport.headObject(key);
  if (!meta) {
    throw new Error(`Verification failed: uploaded object is missing (${key}).`);
  }
  if (meta.contentLength !== expectedLength) {
    throw new Error(
      `Verification failed: object size mismatch for ${key} (expected ${expectedLength}, got ${meta.contentLength}).`,
    );
  }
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

interface ParsedCliArgs {
  readonly command: "publish" | "pause" | "rollback" | "help";
  readonly dir?: string;
  readonly manifestPath?: string;
  readonly version?: string;
  readonly bucket?: string;
  readonly dryRun: boolean;
}

function readOptionValue(argv: readonly string[], index: number, flag: string): string {
  const value = argv[index + 1];
  if (!value || value.startsWith("-")) {
    throw new Error(`Missing value for ${flag}.`);
  }
  return value;
}

function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  const first = argv[0];
  if (!first || first === "-h" || first === "--help" || first === "help") {
    return { command: "help", dryRun: false };
  }
  if (first !== "publish" && first !== "pause" && first !== "rollback") {
    throw new Error(`Unknown command: ${first}`);
  }

  let dir: string | undefined;
  let manifestPath: string | undefined;
  let version: string | undefined;
  let bucket: string | undefined;
  let dryRun = false;

  for (let i = 1; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token) continue;
    if (token === "--help" || token === "-h") {
      return { command: "help", dryRun: false };
    }
    if (token === "--dry-run") {
      dryRun = true;
      continue;
    }
    if (token === "--dir") {
      dir = readOptionValue(argv, i, "--dir");
      i += 1;
      continue;
    }
    if (token === "--manifest") {
      manifestPath = readOptionValue(argv, i, "--manifest");
      i += 1;
      continue;
    }
    if (token === "--bucket") {
      bucket = readOptionValue(argv, i, "--bucket");
      i += 1;
      continue;
    }
    if (token === "--version") {
      version = readOptionValue(argv, i, "--version");
      i += 1;
      continue;
    }
    if (first === "rollback" && !token.startsWith("-") && !version) {
      version = token;
      continue;
    }
    throw new Error(`Unexpected argument: ${token}`);
  }

  return {
    command: first,
    dryRun,
    ...(dir ? { dir } : {}),
    ...(manifestPath ? { manifestPath } : {}),
    ...(version ? { version } : {}),
    ...(bucket ? { bucket } : {}),
  };
}

function createDryRunNoopTransport(): R2Transport {
  return {
    async putObject() {
      throw new Error("Unexpected write during dry-run.");
    },
    async headObject() {
      throw new Error("Unexpected head during local dry-run.");
    },
    async getObject() {
      throw new Error("Unexpected get during local dry-run.");
    },
  };
}

export async function runCli(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
  deps: CliDeps = {},
): Promise<number> {
  const stdout = deps.stdout ?? ((line: string) => console.log(line));
  const stderr = deps.stderr ?? ((line: string) => console.error(line));

  try {
    const parsed = parseCliArgs(argv);
    if (parsed.command === "help") {
      stdout(USAGE);
      return 0;
    }

    const resolveTransport = (): R2Transport => {
      if (deps.transport) return deps.transport;
      return createS3R2Transport(resolveS3R2ConfigFromEnv(env, parsed.bucket));
    };

    if (parsed.command === "publish") {
      if (!parsed.dir) {
        throw new Error("publish requires --dir <path>.");
      }
      const transport = parsed.dryRun ? createDryRunNoopTransport() : resolveTransport();
      const result = await publishRelease({
        transport,
        dir: parsed.dir,
        ...(parsed.manifestPath ? { manifestPath: parsed.manifestPath } : {}),
        dryRun: parsed.dryRun,
      });
      stdout(JSON.stringify({ command: "publish", ...result }, null, 2));
      return 0;
    }

    if (parsed.command === "pause") {
      const result = await pauseChannel({
        transport: resolveTransport(),
        dryRun: parsed.dryRun,
      });
      stdout(
        JSON.stringify(
          {
            command: "pause",
            dryRun: result.dryRun,
            manifestKey: result.manifestKey,
            version: result.manifest.version,
            paused: result.manifest.paused,
          },
          null,
          2,
        ),
      );
      return 0;
    }

    if (!parsed.version) {
      throw new Error("rollback requires <version>.");
    }
    const result = await rollbackChannel({
      transport: resolveTransport(),
      version: parsed.version,
      dryRun: parsed.dryRun,
    });
    stdout(
      JSON.stringify(
        {
          command: "rollback",
          dryRun: result.dryRun,
          version: result.version,
          manifestKey: result.manifestKey,
          paused: result.manifest.paused,
          verifiedCount: result.verifiedKeys.length,
        },
        null,
        2,
      ),
    );
    return 0;
  } catch (error) {
    stderr(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

const invokedPath = process.argv[1];
if (invokedPath && import.meta.url === pathToFileURL(resolve(invokedPath)).href) {
  const code = await runCli(process.argv.slice(2));
  process.exit(code);
}
