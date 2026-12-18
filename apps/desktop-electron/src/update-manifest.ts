import { z } from "zod";

export const DEFAULT_UPDATE_ORIGIN = "https://updates.sigo.sh";
export const UPDATE_CHANNEL = "stable" as const;
export const MANIFEST_PATH = "stable/manifest.json";
export const IMMUTABLE_CACHE_CONTROL = "public, max-age=31536000, immutable";
export const MANIFEST_CACHE_CONTROL = "public, max-age=60, must-revalidate";

/** Strict three-part semver without leading zeros, prerelease, or build metadata. */
export const SEMVER_RE = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;

export const UPDATE_PLATFORM_KEYS = [
  "darwin-arm64",
  "darwin-x64",
  "linux-x64",
  "linux-arm64",
  "win32-x64",
] as const;

export type UpdatePlatformKey = (typeof UPDATE_PLATFORM_KEYS)[number];

export const RELEASE_CHANNEL_YML_FILES = [
  "latest-mac.yml",
  "latest-linux.yml",
  "latest-linux-arm64.yml",
] as const;

export interface ReleaseArtifactNames {
  readonly macArm64Zip: string;
  readonly macArm64Blockmap: string;
  readonly macX64Zip: string;
  readonly macX64Blockmap: string;
  readonly linuxX64AppImage: string;
  readonly linuxArm64AppImage: string;
}

export function parseSemver(version: string): readonly [number, number, number] | undefined {
  const match = SEMVER_RE.exec(version);
  if (!match) return undefined;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (
    !Number.isSafeInteger(major) ||
    !Number.isSafeInteger(minor) ||
    !Number.isSafeInteger(patch)
  ) {
    return undefined;
  }
  return [major, minor, patch];
}

export function compareSemver(left: string, right: string): -1 | 0 | 1 {
  const a = parseSemver(left);
  const b = parseSemver(right);
  if (!a || !b) {
    throw new Error("Expected strict three-part semver versions.");
  }
  for (let i = 0; i < 3; i += 1) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    if (av < bv) return -1;
    if (av > bv) return 1;
  }
  return 0;
}

export const semverSchema = z
  .string()
  .regex(SEMVER_RE, "Expected strict three-part semver (X.Y.Z).")
  .refine((value) => value !== "0.0.0", "Version must be greater than 0.0.0.");

export const updatePlatformModeSchema = z.enum(["auto", "manual"]);
export type UpdatePlatformMode = z.infer<typeof updatePlatformModeSchema>;

export function isAllowedReleaseLink(raw: string): boolean {
  if (raw.length === 0 || raw.length > 2048) return false;
  const parsed = URL.parse(raw);
  if (!parsed || parsed.protocol !== "https:" || parsed.username || parsed.password) {
    return false;
  }
  if (parsed.hostname === "github.com") {
    return (
      parsed.pathname === "/sigoai/sigo/releases" ||
      parsed.pathname.startsWith("/sigoai/sigo/releases/")
    );
  }
  return parsed.hostname === "updates.sigo.sh";
}

export const releaseUrlSchema = z
  .string()
  .url()
  .max(2048)
  .refine(isAllowedReleaseLink, "Expected an allowed https release URL.");

export const feedPathSchema = z
  .string()
  .regex(
    /^releases\/v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\/$/,
    "Expected relative feedPath matching releases/vX.Y.Z/.",
  );

export const updatePlatformPolicySchema = z.strictObject({
  mode: updatePlatformModeSchema,
  downloadUrl: releaseUrlSchema,
});

export type UpdatePlatformPolicy = z.infer<typeof updatePlatformPolicySchema>;

export const updateManifestSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    channel: z.literal(UPDATE_CHANNEL),
    version: semverSchema,
    publishedAt: z.iso.datetime({ offset: true }),
    paused: z.boolean(),
    minimumVersion: semverSchema.optional(),
    releaseNotesUrl: releaseUrlSchema,
    feedPath: feedPathSchema,
    platforms: z.strictObject({
      "darwin-arm64": updatePlatformPolicySchema,
      "darwin-x64": updatePlatformPolicySchema,
      "linux-x64": updatePlatformPolicySchema,
      "linux-arm64": updatePlatformPolicySchema,
      "win32-x64": updatePlatformPolicySchema,
    }),
  })
  .superRefine((manifest, ctx) => {
    if (manifest.feedPath !== `releases/v${manifest.version}/`) {
      ctx.addIssue({
        code: "custom",
        path: ["feedPath"],
        message: "feedPath must match releases/v<version>/.",
      });
    }
    if (
      manifest.minimumVersion !== undefined &&
      compareSemver(manifest.minimumVersion, manifest.version) > 0
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["minimumVersion"],
        message: "minimumVersion cannot exceed version.",
      });
    }
  });

export type UpdateManifest = z.infer<typeof updateManifestSchema>;

export function defaultReleaseNotesUrl(version: string): string {
  return `https://github.com/sigoai/sigo/releases/tag/desktop-v${version}`;
}

export function isLoopbackHostname(hostname: string): boolean {
  return hostname === "127.0.0.1" || hostname === "[::1]";
}

export interface ResolvedUpdateOrigin {
  origin: URL;
  isOverride: boolean;
}

/**
 * Resolve the Desktop update origin. Production always uses HTTPS; an explicit
 * override may use http://127.0.0.1 or http://[::1] for local testing.
 */
export function resolveUpdateOrigin(rawOverride?: string): ResolvedUpdateOrigin | undefined {
  const trimmed = rawOverride?.trim();
  if (!trimmed) {
    return { origin: new URL(DEFAULT_UPDATE_ORIGIN), isOverride: false };
  }
  const parsed = URL.parse(trimmed);
  if (!parsed || parsed.username || parsed.password || parsed.search || parsed.hash) {
    return undefined;
  }
  if (parsed.pathname !== "/" && parsed.pathname !== "") {
    return undefined;
  }
  if (parsed.protocol === "https:") {
    return { origin: new URL(parsed.origin), isOverride: true };
  }
  if (parsed.protocol === "http:" && isLoopbackHostname(parsed.hostname)) {
    return { origin: new URL(parsed.origin), isOverride: true };
  }
  return undefined;
}

export function resolveManifestUrl(origin: URL): URL {
  return new URL(MANIFEST_PATH, origin);
}

/**
 * Resolve a manifest feedPath against the update origin while preventing
 * cross-origin redirects, query/hash smuggling, and path traversal.
 */
export function resolveFeedUrl(origin: URL, feedPath: string): URL | undefined {
  if (!feedPathSchema.safeParse(feedPath).success) return undefined;
  const resolved = URL.parse(feedPath, origin);
  if (!resolved) return undefined;
  if (resolved.origin !== origin.origin) return undefined;
  if (resolved.pathname !== `/${feedPath}`) return undefined;
  if (resolved.search || resolved.hash) return undefined;
  return resolved;
}

export function resolvePlatformKey(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): UpdatePlatformKey | undefined {
  const candidate = `${platform}-${arch}`;
  for (const key of UPDATE_PLATFORM_KEYS) {
    if (key === candidate) return key;
  }
  return undefined;
}

/** Returns canonical Desktop auto-update archive and blockmap filenames for a release version. */
export function releaseArtifactNames(version: string): ReleaseArtifactNames {
  const parsed = semverSchema.safeParse(version);
  if (!parsed.success) {
    throw new Error(`Invalid release version: ${version}`);
  }
  const macArm64Zip = `Sigo-${version}-mac-arm64.zip`;
  const macX64Zip = `Sigo-${version}-mac-x64.zip`;
  return {
    macArm64Zip,
    macArm64Blockmap: `${macArm64Zip}.blockmap`,
    macX64Zip,
    macX64Blockmap: `${macX64Zip}.blockmap`,
    linuxX64AppImage: `Sigo-${version}-linux-x64.AppImage`,
    linuxArm64AppImage: `Sigo-${version}-linux-arm64.AppImage`,
  };
}

/** Returns all immutable updater feed metadata and binary filenames required under `releases/vX.Y.Z/`. */
export function requiredReleaseArtifacts(version: string): readonly string[] {
  const names = releaseArtifactNames(version);
  return [
    ...RELEASE_CHANNEL_YML_FILES,
    names.macArm64Zip,
    names.macArm64Blockmap,
    names.macX64Zip,
    names.macX64Blockmap,
    names.linuxX64AppImage,
    names.linuxArm64AppImage,
  ];
}

/** Returns every immutable object required under `releases/vX.Y.Z/`, including the versioned `manifest.json`. */
export function requiredReleaseFiles(version: string): readonly string[] {
  return [...requiredReleaseArtifacts(version), "manifest.json"];
}
