import { createHash, createHmac } from "node:crypto";
import process from "node:process";

import { z } from "zod";

export const DEFAULT_R2_BUCKET = "sigo-desktop-updates";

export interface R2ObjectMetadata {
  readonly contentLength: number;
  readonly cacheControl?: string;
  readonly contentType?: string;
}

export interface R2PutObjectInput {
  readonly key: string;
  readonly body: Uint8Array;
  readonly cacheControl: string;
  readonly contentType: string;
}

export interface R2GetObjectResult {
  readonly body: Uint8Array;
  readonly contentLength: number;
  readonly cacheControl?: string;
  readonly contentType?: string;
}

export interface R2Transport {
  putObject(input: R2PutObjectInput): Promise<void>;
  headObject(key: string): Promise<R2ObjectMetadata | undefined>;
  getObject(key: string): Promise<R2GetObjectResult | undefined>;
}

const s3EnvSchema = z.object({
  CLOUDFLARE_ACCOUNT_ID: z.string().trim().min(1),
  R2_UPDATES_ACCESS_KEY_ID: z.string().trim().min(1),
  R2_UPDATES_SECRET_ACCESS_KEY: z.string().trim().min(1),
  R2_UPDATES_BUCKET: z.string().trim().min(1).optional(),
  R2_UPDATES_ENDPOINT: z.string().trim().url().optional(),
});

function sha256Hex(data: Uint8Array | string): string {
  return createHash("sha256").update(data).digest("hex");
}

function hmacSha256(key: Uint8Array | string, data: string): Uint8Array {
  return new Uint8Array(createHmac("sha256", key).update(data).digest());
}

function encodeRfc3986Segment(segment: string): string {
  return encodeURIComponent(segment).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function encodeS3Path(bucket: string, key: string): string {
  const cleanKey = key.replace(/^\/+/, "");
  return `/${encodeRfc3986Segment(bucket)}/${cleanKey.split("/").map(encodeRfc3986Segment).join("/")}`;
}

export function createR2TransportFromEnv(env: NodeJS.ProcessEnv = process.env): R2Transport {
  const cfg = s3EnvSchema.parse({
    CLOUDFLARE_ACCOUNT_ID: env["CLOUDFLARE_ACCOUNT_ID"],
    R2_UPDATES_ACCESS_KEY_ID: env["R2_UPDATES_ACCESS_KEY_ID"],
    R2_UPDATES_SECRET_ACCESS_KEY: env["R2_UPDATES_SECRET_ACCESS_KEY"],
    ...(env["R2_UPDATES_BUCKET"]?.trim() ? { R2_UPDATES_BUCKET: env["R2_UPDATES_BUCKET"] } : {}),
    ...(env["R2_UPDATES_ENDPOINT"]?.trim()
      ? { R2_UPDATES_ENDPOINT: env["R2_UPDATES_ENDPOINT"] }
      : {}),
  });
  const bucket = cfg.R2_UPDATES_BUCKET ?? DEFAULT_R2_BUCKET;
  const endpointOrigin = new URL(
    cfg.R2_UPDATES_ENDPOINT ?? `https://${cfg.CLOUDFLARE_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  );
  if (endpointOrigin.protocol !== "https:") {
    throw new Error("R2 endpoint must use https.");
  }

  async function signedRequest(
    method: "PUT" | "HEAD" | "GET",
    key: string,
    body?: Uint8Array,
    extraHeaders: Record<string, string> = {},
  ): Promise<Response> {
    const url = new URL(endpointOrigin.origin);
    url.pathname = encodeS3Path(bucket, key);
    const now = new Date().toISOString();
    const dateStamp = `${now.slice(0, 4)}${now.slice(5, 7)}${now.slice(8, 10)}`;
    const amzDate = `${dateStamp}T${now.slice(11, 13)}${now.slice(14, 16)}${now.slice(17, 19)}Z`;
    const payloadHash = body ? sha256Hex(body) : sha256Hex("");
    const headers: Record<string, string> = {
      host: url.host,
      "x-amz-content-sha256": payloadHash,
      "x-amz-date": amzDate,
      ...Object.fromEntries(
        Object.entries(extraHeaders).map(([k, v]) => [k.toLowerCase(), v.trim()]),
      ),
    };
    const sorted = Object.keys(headers).sort();
    const canonicalHeaders = sorted.map((k) => `${k}:${headers[k] ?? ""}\n`).join("");
    const signedHeaders = sorted.join(";");
    const canonicalRequest = [
      method,
      url.pathname,
      "",
      canonicalHeaders,
      signedHeaders,
      payloadHash,
    ].join("\n");
    const scope = `${dateStamp}/auto/s3/aws4_request`;
    const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256Hex(canonicalRequest)].join(
      "\n",
    );
    const kDate = hmacSha256(`AWS4${cfg.R2_UPDATES_SECRET_ACCESS_KEY}`, dateStamp);
    const kRegion = hmacSha256(kDate, "auto");
    const kService = hmacSha256(kRegion, "s3");
    const kSigning = hmacSha256(kService, "aws4_request");
    const signature = createHmac("sha256", kSigning).update(stringToSign).digest("hex");

    const outgoing: Record<string, string> = {};
    for (const k of sorted) {
      if (k === "host") continue;
      const val = headers[k];
      if (val !== undefined) outgoing[k] = val;
    }
    outgoing["authorization"] =
      `AWS4-HMAC-SHA256 Credential=${cfg.R2_UPDATES_ACCESS_KEY_ID}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

    const requestBody = body ? Uint8Array.from(body) : undefined;
    return fetch(url.toString(), {
      method,
      headers: outgoing,
      ...(requestBody !== undefined ? { body: requestBody } : {}),
    });
  }

  return {
    async putObject(input) {
      const res = await signedRequest("PUT", input.key, input.body, {
        "cache-control": input.cacheControl,
        "content-type": input.contentType,
      });
      if (!res.ok) throw new Error(`R2 PUT failed for ${input.key} (HTTP ${res.status}).`);
    },
    async headObject(key) {
      const res = await signedRequest("HEAD", key, undefined, { "accept-encoding": "identity" });
      if (res.status === 404) return undefined;
      if (!res.ok) throw new Error(`R2 HEAD failed for ${key} (HTTP ${res.status}).`);
      const len = Number(res.headers.get("content-length"));
      if (!Number.isSafeInteger(len)) throw new Error(`Invalid Content-Length for ${key}.`);
      const cacheControl = res.headers.get("cache-control");
      const contentType = res.headers.get("content-type");
      return {
        contentLength: len,
        ...(cacheControl ? { cacheControl } : {}),
        ...(contentType ? { contentType } : {}),
      };
    },
    async getObject(key) {
      const res = await signedRequest("GET", key);
      if (res.status === 404) return undefined;
      if (!res.ok) throw new Error(`R2 GET failed for ${key} (HTTP ${res.status}).`);
      const body = new Uint8Array(await res.arrayBuffer());
      return { body, contentLength: body.byteLength };
    },
  };
}
