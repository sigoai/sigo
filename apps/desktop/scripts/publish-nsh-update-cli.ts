// CLI entrypoint for the signed NSH Desktop update feed generator and R2 publisher.
import process from "node:process";

import { formatCanonicalUtcTimestamp } from "./nsh-update-manifest.ts";
import { DEFAULT_IDLE_RELEASE_LIMITS_PATH } from "./publish-nsh-idle-gate.ts";
import {
  createR2TransportFromEnv,
  publishMinimumVersion,
  publishNshRelease,
  stageNshUpdateArtifacts,
} from "./publish-nsh-update-lib.ts";

function argValue(args: readonly string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  if (index === -1 || index + 1 >= args.length) return undefined;
  return args[index + 1];
}

export async function main(argv: readonly string[]): Promise<number> {
  const [command, ...rest] = argv;
  if (command === "stage") {
    const version = argValue(rest, "--version");
    const archivePath = argValue(rest, "--archive");
    const packagedArchiveSha256 = argValue(rest, "--archive-sha256");
    const outputDir = argValue(rest, "--out");
    const signingKey = process.env["SIGO_DESKTOP_UPDATE_SIGNING_KEY"]?.trim();
    if (!version || !archivePath || !packagedArchiveSha256 || !outputDir || !signingKey) {
      console.error(
        "Usage: SIGO_DESKTOP_UPDATE_SIGNING_KEY=... node publish-nsh-update.ts stage --version <X.Y.Z> --archive <path> --archive-sha256 <package job digest> --out <dir>",
      );
      return 2;
    }
    const baseUrl = argValue(rest, "--base-url");
    const notes = argValue(rest, "--notes");
    const staged = stageNshUpdateArtifacts({
      version,
      archivePath,
      packagedArchiveSha256,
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
    const packagedArchiveSha256 = argValue(rest, "--archive-sha256");
    const manifestPath = argValue(rest, "--manifest");
    const signaturePath = argValue(rest, "--signature");
    const publicKeyPin =
      argValue(rest, "--public-key") ?? process.env["SIGO_DESKTOP_UPDATE_PUBLIC_KEY"]?.trim();
    const advanceFeed = !rest.includes("--pause");
    const dryRun = rest.includes("--dry-run");
    const evidencePath = argValue(rest, "--evidence");
    const limitsPath = argValue(rest, "--limits") ?? DEFAULT_IDLE_RELEASE_LIMITS_PATH;
    const commit = argValue(rest, "--commit");
    if (
      !version ||
      !archivePath ||
      !packagedArchiveSha256 ||
      !manifestPath ||
      !signaturePath ||
      !publicKeyPin ||
      !evidencePath ||
      !commit
    ) {
      console.error(
        "Usage: node publish-nsh-update.ts publish --version <X.Y.Z> --archive <path> --archive-sha256 <package job digest> --manifest <path> --signature <path> --public-key <pin> --evidence <release-evidence.json> [--limits <release-limits.json>] --commit <40-char SHA> [--pause] [--dry-run]",
      );
      return 2;
    }
    const transport = createR2TransportFromEnv();
    const result = await publishNshRelease({
      transport,
      version,
      archivePath,
      packagedArchiveSha256,
      manifestPath,
      signaturePath,
      publicKeyPin,
      advanceFeed,
      requireCurrentOrNewer: rest.includes("--require-current-or-newer"),
      dryRun,
      idleReleaseEvidencePath: evidencePath,
      idleReleaseLimitsPolicyPath: limitsPath,
      expectedCommit: commit,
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
