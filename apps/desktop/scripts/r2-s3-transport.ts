import { createHash, createHmac } from "node:crypto";

import { z } from "zod";

export const DEFAULT_R2_BUCKET = "sigo-desktop-updates";

export interface R2ObjectMetadata {
  readonly contentLength: number;
  readonly cacheControl?: string;
  readonly contentType?: string;
  readonly etag?: string;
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
  deleteObject?(key: string): Promise<void>;
}

export interface S3R2Config {
  readonly accountId: string;
  readonly bucket: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly sessionToken?: string;
  readonly endpoint?: string;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => Date;
}

const s3EnvSchema = z.object({
  CLOUDFLARE_ACCOUNT_ID: z.string().trim().min(1, "CLOUDFLARE_ACCOUNT_ID is required."),
  R2_UPDATES_ACCESS_KEY_ID: z.string().trim().min(1, "R2_UPDATES_ACCESS_KEY_ID is required."),
  R2_UPDATES_SECRET_ACCESS_KEY: z
    .string()
    .trim()
    .min(1, "R2_UPDATES_SECRET_ACCESS_KEY is required."),
  R2_UPDATES_SESSION_TOKEN: z.string().trim().min(1).optional(),
  R2_UPDATES_BUCKET: z.string().trim().min(1).optional(),
  R2_UPDATES_ENDPOINT: z.string().trim().url().optional(),
});

const EMPTY_SHA256_HEX = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
const AWS_REGION = "auto";
const AWS_SERVICE = "s3";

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
  const encodedBucket = encodeRfc3986Segment(bucket);
  const encodedKey = cleanKey
    .split("/")
    .map((segment) => encodeRfc3986Segment(segment))
    .join("/");
  return `/${encodedBucket}/${encodedKey}`;
}

function formatAmzDate(date: Date): { amzDate: string; dateStamp: string } {
  const iso = date.toISOString();
  const dateStamp = `${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}`;
  const timeStamp = `${iso.slice(11, 13)}${iso.slice(14, 16)}${iso.slice(17, 19)}`;
  return {
    amzDate: `${dateStamp}T${timeStamp}Z`,
    dateStamp,
  };
}

function buildSignedHeaders(params: {
  method: "PUT" | "HEAD" | "GET" | "DELETE";
  url: URL;
  payloadHash: string;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
  extraHeaders?: Record<string, string>;
  date: Date;
}): Record<string, string> {
  const { amzDate, dateStamp } = formatAmzDate(params.date);
  const headers: Record<string, string> = {
    host: params.url.host,
    "x-amz-content-sha256": params.payloadHash,
    "x-amz-date": amzDate,
  };

  if (params.sessionToken) {
    headers["x-amz-security-token"] = params.sessionToken;
  }

  if (params.extraHeaders) {
    for (const [rawKey, rawValue] of Object.entries(params.extraHeaders)) {
      headers[rawKey.toLowerCase()] = rawValue.trim();
    }
  }

  const sortedNames = Object.keys(headers).sort();
  const canonicalHeaders = sortedNames.map((name) => `${name}:${headers[name] ?? ""}\n`).join("");
  const signedHeaders = sortedNames.join(";");
  const canonicalRequest = [
    params.method,
    params.url.pathname,
    "",
    canonicalHeaders,
    signedHeaders,
    params.payloadHash,
  ].join("\n");

  const credentialScope = `${dateStamp}/${AWS_REGION}/${AWS_SERVICE}/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join("\n");

  const kDate = hmacSha256(`AWS4${params.secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, AWS_REGION);
  const kService = hmacSha256(kRegion, AWS_SERVICE);
  const kSigning = hmacSha256(kService, "aws4_request");
  const signature = createHmac("sha256", kSigning).update(stringToSign).digest("hex");

  const outgoing: Record<string, string> = {};
  for (const name of sortedNames) {
    if (name === "host") continue;
    const value = headers[name];
    if (value !== undefined) {
      outgoing[name] = value;
    }
  }
  outgoing["authorization"] =
    `AWS4-HMAC-SHA256 Credential=${params.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  return outgoing;
}

function parseContentLength(headerValue: string | null, fallback = 0): number {
  if (headerValue === null) return fallback;
  const parsed = Number(headerValue);
  if (!Number.isSafeInteger(parsed) || parsed < 0) return fallback;
  return parsed;
}

export function resolveS3R2ConfigFromEnv(
  env: NodeJS.ProcessEnv,
  bucketOverride?: string,
): S3R2Config {
  const normalized: Record<string, string | undefined> = {
    CLOUDFLARE_ACCOUNT_ID: env["CLOUDFLARE_ACCOUNT_ID"],
    R2_UPDATES_ACCESS_KEY_ID: env["R2_UPDATES_ACCESS_KEY_ID"],
    R2_UPDATES_SECRET_ACCESS_KEY: env["R2_UPDATES_SECRET_ACCESS_KEY"],
    ...(env["R2_UPDATES_SESSION_TOKEN"]?.trim()
      ? { R2_UPDATES_SESSION_TOKEN: env["R2_UPDATES_SESSION_TOKEN"] }
      : {}),
    ...(env["R2_UPDATES_BUCKET"]?.trim() ? { R2_UPDATES_BUCKET: env["R2_UPDATES_BUCKET"] } : {}),
    ...(env["R2_UPDATES_ENDPOINT"]?.trim()
      ? { R2_UPDATES_ENDPOINT: env["R2_UPDATES_ENDPOINT"] }
      : {}),
  };

  const parsed = s3EnvSchema.safeParse(normalized);
  if (!parsed.success) {
    const details = parsed.error.issues.map((issue) => issue.message).join("; ");
    throw new Error(`Missing or invalid R2 S3 environment configuration: ${details}`);
  }

  return {
    accountId: parsed.data.CLOUDFLARE_ACCOUNT_ID,
    bucket: bucketOverride?.trim() || parsed.data.R2_UPDATES_BUCKET || DEFAULT_R2_BUCKET,
    accessKeyId: parsed.data.R2_UPDATES_ACCESS_KEY_ID,
    secretAccessKey: parsed.data.R2_UPDATES_SECRET_ACCESS_KEY,
    ...(parsed.data.R2_UPDATES_SESSION_TOKEN
      ? { sessionToken: parsed.data.R2_UPDATES_SESSION_TOKEN }
      : {}),
    ...(parsed.data.R2_UPDATES_ENDPOINT ? { endpoint: parsed.data.R2_UPDATES_ENDPOINT } : {}),
  };
}

export function createS3R2Transport(config: S3R2Config): R2Transport {
  const endpointOrigin = new URL(
    config.endpoint ?? `https://${config.accountId}.r2.cloudflarestorage.com`,
  );
  if (endpointOrigin.protocol !== "https:") {
    throw new Error("R2 S3 endpoint must use https.");
  }
  const fetchImpl = config.fetchImpl ?? fetch;
  const now = config.now ?? (() => new Date());

  function objectUrl(key: string): URL {
    const url = new URL(endpointOrigin.origin);
    url.pathname = encodeS3Path(config.bucket, key);
    return url;
  }

  async function signedRequest(
    method: "PUT" | "HEAD" | "GET" | "DELETE",
    key: string,
    body?: Uint8Array,
    extraHeaders?: Record<string, string>,
  ): Promise<Response> {
    const url = objectUrl(key);
    const payloadHash = body ? sha256Hex(body) : EMPTY_SHA256_HEX;
    const headers = buildSignedHeaders({
      method,
      url,
      payloadHash,
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
      ...(config.sessionToken ? { sessionToken: config.sessionToken } : {}),
      ...(extraHeaders ? { extraHeaders } : {}),
      date: now(),
    });
    const requestBody = body
      ? Buffer.from(body.buffer, body.byteOffset, body.byteLength)
      : undefined;
    return fetchImpl(url.toString(), {
      method,
      headers,
      ...(requestBody !== undefined ? { body: requestBody } : {}),
    });
  }

  return {
    async putObject(input: R2PutObjectInput): Promise<void> {
      const response = await signedRequest("PUT", input.key, input.body, {
        "cache-control": input.cacheControl,
        "content-type": input.contentType,
      });
      if (!response.ok) {
        throw new Error(
          `R2 PUT failed for bucket ${config.bucket} key ${input.key} (HTTP ${response.status}).`,
        );
      }
    },

    async headObject(key: string): Promise<R2ObjectMetadata | undefined> {
      const response = await signedRequest("HEAD", key);
      if (response.status === 404) return undefined;
      if (!response.ok) {
        throw new Error(
          `R2 HEAD failed for bucket ${config.bucket} key ${key} (HTTP ${response.status}).`,
        );
      }
      const cacheControl = response.headers.get("cache-control");
      const contentType = response.headers.get("content-type");
      const etag = response.headers.get("etag");
      return {
        contentLength: parseContentLength(response.headers.get("content-length")),
        ...(cacheControl ? { cacheControl } : {}),
        ...(contentType ? { contentType } : {}),
        ...(etag ? { etag } : {}),
      };
    },

    async getObject(key: string): Promise<R2GetObjectResult | undefined> {
      const response = await signedRequest("GET", key);
      if (response.status === 404) return undefined;
      if (!response.ok) {
        throw new Error(
          `R2 GET failed for bucket ${config.bucket} key ${key} (HTTP ${response.status}).`,
        );
      }
      const body = new Uint8Array(await response.arrayBuffer());
      const cacheControl = response.headers.get("cache-control");
      const contentType = response.headers.get("content-type");
      return {
        body,
        contentLength: parseContentLength(response.headers.get("content-length"), body.byteLength),
        ...(cacheControl ? { cacheControl } : {}),
        ...(contentType ? { contentType } : {}),
      };
    },

    async deleteObject(key: string): Promise<void> {
      const response = await signedRequest("DELETE", key);
      if (response.status === 404 || response.ok) return;
      throw new Error(
        `R2 DELETE failed for bucket ${config.bucket} key ${key} (HTTP ${response.status}).`,
      );
    },
  };
}
