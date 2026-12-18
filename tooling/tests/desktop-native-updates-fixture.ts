// Local HTTP update-feed test fixture for NSH Desktop updates (ADR-0087 section 7, SIGO-1051).
// Serves dynamically Ed25519-signed `latest.json` + `latest.json.sig`, signed `minimum-version.json`,
// and complete-app `.tar.gz` archives over loopback HTTP while recording every incoming request.
import { createHash, generateKeyPairSync } from "node:crypto";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import {
  deriveEd25519PublicKeyBase64Url,
  formatCanonicalUtcTimestamp,
  NSH_DESKTOP_APP_ID,
  NSH_MACOS_ARM64_PLATFORM,
  signMinimumVersionPolicy,
  signNshManifestBytes,
} from "../../apps/desktop/scripts/publish-nsh-update.ts";

export interface RecordedFeedRequest {
  readonly url: string | undefined;
  readonly headers: IncomingHttpHeaders;
}

export interface UpdateFeedState {
  version: string;
  mode: "auto" | "manual" | "paused" | "error" | "tamperedManifest" | "otaPackage";
  notes?: string;
  minimumVersion?: string;
  tamperMinimumVersion?: boolean;
  expiredMinimumVersion?: boolean;
  archiveBytes?: Buffer;
  corruptArchive?: boolean;
  delayArchiveMs?: number;
}

export interface NativeUpdateFeedServer {
  readonly origin: string;
  readonly feedUrl: string;
  readonly publicKeyPin: string;
  readonly state: UpdateFeedState;
  readonly requests: RecordedFeedRequest[];
  clearRequests(): void;
  close(): Promise<void>;
}

export async function startNativeUpdateFeedServer(
  initial: Partial<UpdateFeedState> = {},
): Promise<NativeUpdateFeedServer> {
  const { privateKey } = generateKeyPairSync("ed25519");
  const pkcs8Base64 = privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
  const publicKeyPin = deriveEd25519PublicKeyBase64Url(pkcs8Base64);

  const state: UpdateFeedState = {
    version: initial.version ?? "0.1.0",
    mode: initial.mode ?? "auto",
    ...(initial.notes && { notes: initial.notes }),
    ...(initial.minimumVersion && { minimumVersion: initial.minimumVersion }),
    ...(initial.tamperMinimumVersion && { tamperMinimumVersion: initial.tamperMinimumVersion }),
    ...(initial.expiredMinimumVersion && { expiredMinimumVersion: initial.expiredMinimumVersion }),
    archiveBytes:
      initial.archiveBytes ?? Buffer.from("sigo-nsh-complete-app-archive-bytes", "utf8"),
    ...(initial.corruptArchive && { corruptArchive: initial.corruptArchive }),
    ...(initial.delayArchiveMs && { delayArchiveMs: initial.delayArchiveMs }),
  };

  const requests: RecordedFeedRequest[] = [];
  let latestSignedManifest = Buffer.alloc(0);
  let latestSignature = "";

  function buildManifestPayload(): { bytes: Buffer; signature: string } {
    const archive = state.archiveBytes ?? Buffer.from("sigo-archive", "utf8");
    const sha256 = createHash("sha256").update(archive).digest("hex");
    const releaseNotesUrl = `https://github.com/sigoai/sigo/releases/tag/desktop-nsh-v${state.version}`;

    const baseManifest: Record<string, unknown> = {
      id: NSH_DESKTOP_APP_ID,
      version: state.version,
      notes: state.notes ?? `Sigo ${state.version} release`,
      releaseNotesUrl,
      platforms:
        state.mode === "paused"
          ? {}
          : {
              [NSH_MACOS_ARM64_PLATFORM]:
                state.mode === "manual"
                  ? { url: releaseNotesUrl }
                  : {
                      url: `releases/v${state.version}/Sigo-${state.version}-macos-aarch64.tar.gz`,
                      sha256,
                      size: archive.byteLength,
                    },
            },
    };
    if (state.mode === "otaPackage") {
      baseManifest["package"] = {
        version: state.version,
        build: 99,
        url: "Sigo.nshpkg",
        sha256,
      };
    }

    const bytes = Buffer.from(`${JSON.stringify(baseManifest, null, 2)}\n`, "utf8");
    const signature =
      state.mode === "tamperedManifest"
        ? Buffer.alloc(64, 0x41).toString("base64")
        : signNshManifestBytes(bytes, pkcs8Base64);
    latestSignedManifest = bytes;
    latestSignature = signature;
    return { bytes, signature };
  }

  const server: Server = createServer((req, res) => {
    requests.push({ url: req.url, headers: req.headers });
    const reqUrl = req.url ?? "/";

    if (reqUrl === "/minimum-version.json") {
      if (!state.minimumVersion) {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "not_found" }));
        return;
      }
      const now = Date.now();
      const publishedAt = formatCanonicalUtcTimestamp(now - 60_000);
      const expiresAt = state.expiredMinimumVersion
        ? formatCanonicalUtcTimestamp(now - 1_000)
        : formatCanonicalUtcTimestamp(now + 86_400_000);
      const releaseUrl = `https://github.com/sigoai/sigo/releases/tag/desktop-nsh-v${state.minimumVersion}`;
      const envelope = signMinimumVersionPolicy(
        {
          schemaVersion: 1,
          channel: "stable",
          minimumVersion: state.minimumVersion,
          publishedAt,
          expiresAt,
          downloadUrl: releaseUrl,
          releaseNotesUrl: releaseUrl,
          reason: "Minimum version policy active",
        },
        pkcs8Base64,
      );
      const wire = state.tamperMinimumVersion
        ? { ...envelope, signature: "A".repeat(86) }
        : envelope;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(wire));
      return;
    }

    if (reqUrl === "/latest.json") {
      if (state.mode === "error") {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "internal_secret_backend_failure" }));
        return;
      }
      const { bytes } = buildManifestPayload();
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(bytes);
      return;
    }

    if (reqUrl === "/latest.json.sig") {
      if (state.mode === "error") {
        res.writeHead(500, { "Content-Type": "text/plain" });
        res.end("internal_secret_sig_error");
        return;
      }
      if (latestSignedManifest.byteLength === 0) {
        buildManifestPayload();
      }
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end(`${latestSignature}\n`);
      return;
    }

    if (reqUrl.startsWith("/releases/") && reqUrl.endsWith(".tar.gz")) {
      const archive = state.corruptArchive
        ? Buffer.from("corrupted-bytes-mismatching-sha256", "utf8")
        : (state.archiveBytes ?? Buffer.from("sigo-archive", "utf8"));
      res.writeHead(200, {
        "Content-Type": "application/gzip",
        "Content-Length": String(archive.byteLength),
      });
      const delay = state.delayArchiveMs ?? 0;
      if (delay > 0) {
        const midpoint = Math.max(1, Math.floor(archive.byteLength / 2));
        res.write(archive.subarray(0, midpoint));
        setTimeout(() => {
          res.end(archive.subarray(midpoint));
        }, delay);
      } else {
        res.end(archive);
      }
      return;
    }

    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "not_found" }));
  });

  await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const { port } = server.address() as AddressInfo;
  const origin = `http://127.0.0.1:${port}`;

  return {
    origin,
    feedUrl: `${origin}/latest.json`,
    publicKeyPin,
    state,
    requests,
    clearRequests() {
      requests.length = 0;
    },
    close() {
      return new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    },
  };
}
