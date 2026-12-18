import { defaultReleaseNotesUrl, type UpdateManifest } from "../src/update-manifest.ts";

export function makeManifest(overrides: Partial<UpdateManifest> = {}): UpdateManifest {
  const version = overrides.version ?? "0.2.0";
  const releaseNotesUrl = overrides.releaseNotesUrl ?? defaultReleaseNotesUrl(version);
  return {
    schemaVersion: 1,
    channel: "stable",
    version,
    publishedAt: "2026-12-09T12:00:00Z",
    paused: false,
    releaseNotesUrl,
    feedPath: `releases/v${version}/`,
    platforms: {
      "darwin-arm64": { mode: "auto", downloadUrl: releaseNotesUrl },
      "darwin-x64": { mode: "auto", downloadUrl: releaseNotesUrl },
      "linux-x64": { mode: "auto", downloadUrl: releaseNotesUrl },
      "linux-arm64": { mode: "auto", downloadUrl: releaseNotesUrl },
      "win32-x64": { mode: "manual", downloadUrl: releaseNotesUrl },
    },
    ...overrides,
  };
}
