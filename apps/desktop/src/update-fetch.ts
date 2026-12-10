import { request as httpRequest } from "node:http";

import { isLoopbackHostname } from "./update-manifest.ts";

const MAX_MANIFEST_BYTES = 64 * 1024;

export interface ManifestFetchResult {
  readonly status: number;
  readonly bodyText: string;
}

export type ManifestFetcher = (url: URL, signal: AbortSignal) => Promise<ManifestFetchResult>;

/** Anonymous loopback HTTP GET that bypasses `HTTP_PROXY` / `NODE_USE_ENV_PROXY` via `agent: false`. */
function fetchLoopbackManifest(url: URL, signal: AbortSignal): Promise<ManifestFetchResult> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      url,
      {
        method: "GET",
        headers: { Accept: "application/json" },
        agent: false,
        signal,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400) {
          res.resume();
          reject(new Error("Unexpected redirect while fetching update manifest."));
          return;
        }
        const chunks: Buffer[] = [];
        let bytes = 0;
        res.on("data", (chunk: Buffer) => {
          bytes += chunk.byteLength;
          if (bytes > MAX_MANIFEST_BYTES) {
            res.destroy(new Error("Update manifest exceeded maximum size."));
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => {
          resolve({ status, bodyText: Buffer.concat(chunks).toString("utf8") });
        });
        res.on("error", reject);
      },
    );
    req.on("error", reject);
    req.end();
  });
}

/** Fetches `stable/manifest.json` anonymously without credentials or redirects and with bounded response size. */
export async function fetchDefaultManifest(
  url: URL,
  signal: AbortSignal,
): Promise<ManifestFetchResult> {
  if (url.protocol === "http:" && isLoopbackHostname(url.hostname)) {
    return fetchLoopbackManifest(url, signal);
  }
  if (url.protocol !== "https:") {
    throw new Error("Refusing non-HTTPS update manifest URL.");
  }
  const response = await fetch(url, {
    method: "GET",
    headers: { Accept: "application/json" },
    credentials: "omit",
    redirect: "error",
    signal,
  });
  const reader = response.body?.getReader();
  if (!reader) {
    return { status: response.status, bodyText: "" };
  }
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for (;;) {
    const part = await reader.read();
    if (part.done) break;
    bytes += part.value.byteLength;
    if (bytes > MAX_MANIFEST_BYTES) {
      await reader.cancel();
      throw new Error("Update manifest exceeded maximum size.");
    }
    chunks.push(part.value);
  }
  return { status: response.status, bodyText: Buffer.concat(chunks).toString("utf8") };
}
