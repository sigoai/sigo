// Remote cache Worker (ADR-0041): serves the `/v8/artifacts` subset for Turbo and
// `/v1/rust-bin/<target>/<sha256>` for content-addressed Rust release binaries, stored in R2.
//
// - Turbo R2 key: `<team>/<hash>`; the only team is `sigo`.
// - Rust binary R2 key: `rust-bin/<target>/<sha256>`.
// - `Authorization: Bearer <token>` is checked against two comma-separated secrets: `TURBO_WRITE_TOKENS` (CI, may
//   HEAD, GET, and PUT) and `TURBO_READ_TOKENS` (local machines / untrusted PRs, HEAD and GET only). Comparisons are
//   constant time.
// - `GET /v8/artifacts/status` is an unauthenticated health probe with no data. Every other endpoint checks the token
//   (401) before path/team checks; a read token that tries to PUT gets 403.

import { z } from "zod";

interface Env {
  readonly ARTIFACTS: R2Bucket;
  /** Read and write bearer tokens for CI, comma separated. */
  readonly TURBO_WRITE_TOKENS?: unknown;
  /** Read-only bearer tokens for local machines and untrusted PRs, comma separated. */
  readonly TURBO_READ_TOKENS?: unknown;
}

const TEAM = "sigo";
const ARTIFACTS_PREFIX = "/v8/artifacts/";
const RUST_BIN_PREFIX = "/v1/rust-bin/";
// turbo task hashes are alphanumeric; anything else (such as `/` or `..`) never becomes part of a key.
const hashSchema = z.string().regex(/^[0-9a-zA-Z]{1,128}$/);
const rustTargetSchema = z.string().regex(/^[a-z0-9_-]{1,64}$/);
const sha256HexSchema = z.string().regex(/^[0-9a-f]{64}$/);
const positiveContentLengthSchema = z.string().regex(/^[1-9]\d{0,15}$/);
const tokenListSchema = z
  .string()
  .optional()
  .transform((value) =>
    (value ?? "")
      .split(",")
      .map((token) => token.trim())
      .filter((token) => token.length > 0),
  );
// Metadata headers turbo sends on upload; they are stored as R2 custom metadata and returned on download.
const DURATION_HEADER = "x-artifact-duration";
const TAG_HEADER = "x-artifact-tag";
const metadataSchema = z.object({
  duration: z
    .string()
    .regex(/^\d{1,16}$/)
    .nullable(),
  tag: z
    .string()
    .regex(/^[\x21-\x7e]{1,1024}$/)
    .nullable(),
});

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === `${ARTIFACTS_PREFIX}status`) {
      return request.method === "GET"
        ? Response.json({ status: "enabled" })
        : text(405, "method not allowed");
    }

    const isArtifacts = path.startsWith(ARTIFACTS_PREFIX);
    const isRustBin = path.startsWith(RUST_BIN_PREFIX);
    if (!isArtifacts && !isRustBin) return text(404, "not found");

    const authResult = await authorizeRequest(request, env);
    if (authResult instanceof Response) return authResult;

    if (isRustBin) {
      return handleRustBin(request, env.ARTIFACTS, path.slice(RUST_BIN_PREFIX.length), authResult);
    }
    return handleArtifacts(
      request,
      env.ARTIFACTS,
      url,
      path.slice(ARTIFACTS_PREFIX.length),
      authResult,
    );
  },
} satisfies ExportedHandler<Env>;

async function authorizeRequest(request: Request, env: Env): Promise<"write" | "read" | Response> {
  const writeTokens = tokenListSchema.safeParse(env.TURBO_WRITE_TOKENS);
  const readTokens = tokenListSchema.safeParse(env.TURBO_READ_TOKENS);
  if (!writeTokens.success || writeTokens.data.length === 0 || !readTokens.success) {
    console.error("turbo-cache: TURBO_WRITE_TOKENS is missing or invalid; refusing every request");
    return text(500, "server misconfigured");
  }
  const role = await authenticate(request, writeTokens.data, readTokens.data);
  if (role === null) return text(401, "unauthorized");
  return role;
}

async function handleArtifacts(
  request: Request,
  bucket: R2Bucket,
  url: URL,
  rest: string,
  role: "write" | "read",
): Promise<Response> {
  const team = url.searchParams.get("slug") ?? url.searchParams.get("teamId");
  if (team !== TEAM) return text(403, "forbidden team");

  if (rest === "events") {
    return request.method === "POST"
      ? new Response(null, { status: 200 })
      : text(405, "method not allowed");
  }
  if (!hashSchema.safeParse(rest).success) return text(400, "invalid hash");
  const key = `${team}/${rest}`;

  switch (request.method) {
    case "HEAD":
      return headArtifact(bucket, key);
    case "GET":
      return getArtifact(bucket, key);
    case "PUT":
      if (role !== "write") return text(403, "read-only token");
      return putArtifact(bucket, key, request);
    default:
      return text(405, "method not allowed");
  }
}

async function handleRustBin(
  request: Request,
  bucket: R2Bucket,
  rest: string,
  role: "write" | "read",
): Promise<Response> {
  const segments = rest.split("/");
  const target = segments[0];
  const digest = segments[1];
  if (
    segments.length !== 2 ||
    !rustTargetSchema.safeParse(target).success ||
    !sha256HexSchema.safeParse(digest).success
  ) {
    return text(400, "invalid rust binary path");
  }
  const key = `rust-bin/${target}/${digest}`;

  switch (request.method) {
    case "HEAD":
      return headRustBin(bucket, key);
    case "GET":
      return getRustBin(bucket, key);
    case "PUT":
      if (role !== "write") return text(403, "read-only token");
      return putRustBin(bucket, key, request);
    default:
      return text(405, "method not allowed");
  }
}

async function headArtifact(bucket: R2Bucket, key: string): Promise<Response> {
  const object = await bucket.head(key);
  if (object === null) return new Response(null, { status: 404 });
  return new Response(null, { status: 200, headers: artifactHeaders(object) });
}

async function getArtifact(bucket: R2Bucket, key: string): Promise<Response> {
  const object = await bucket.get(key);
  if (object === null) return text(404, "artifact not found");
  return new Response(object.body, { status: 200, headers: artifactHeaders(object) });
}

async function putArtifact(bucket: R2Bucket, key: string, request: Request): Promise<Response> {
  // R2 streaming writes need a known length; the turbo client always sends Content-Length.
  if (request.headers.get("content-length") === null) return text(411, "content-length required");
  if (request.body === null) return text(400, "empty body");

  const metadata = metadataSchema.safeParse({
    duration: request.headers.get(DURATION_HEADER),
    tag: request.headers.get(TAG_HEADER),
  });
  if (!metadata.success) return text(400, "invalid artifact metadata");
  const customMetadata: Record<string, string> = {};
  if (metadata.data.duration !== null) customMetadata["duration"] = metadata.data.duration;
  if (metadata.data.tag !== null) customMetadata["tag"] = metadata.data.tag;

  await bucket.put(key, request.body, {
    httpMetadata: { contentType: "application/octet-stream" },
    customMetadata,
  });
  return Response.json({ urls: [key] }, { status: 200 });
}

async function headRustBin(bucket: R2Bucket, key: string): Promise<Response> {
  const object = await bucket.head(key);
  if (object === null) return new Response(null, { status: 404 });
  return new Response(null, { status: 200, headers: binaryHeaders(object) });
}

async function getRustBin(bucket: R2Bucket, key: string): Promise<Response> {
  const object = await bucket.get(key);
  if (object === null) return text(404, "binary not found");
  return new Response(object.body, { status: 200, headers: binaryHeaders(object) });
}

async function putRustBin(bucket: R2Bucket, key: string, request: Request): Promise<Response> {
  const contentLength = request.headers.get("content-length");
  if (contentLength === null) return text(411, "content-length required");
  if (request.body === null || !positiveContentLengthSchema.safeParse(contentLength).success) {
    return text(400, "invalid content-length or empty body");
  }

  await bucket.put(key, request.body, {
    httpMetadata: { contentType: "application/octet-stream" },
  });
  return Response.json({ key }, { status: 200 });
}

function binaryHeaders(object: R2Object): Headers {
  return new Headers({
    "Content-Type": "application/octet-stream",
    "Content-Length": String(object.size),
  });
}

function artifactHeaders(object: R2Object): Headers {
  const headers = binaryHeaders(object);
  const duration = object.customMetadata?.["duration"];
  const tag = object.customMetadata?.["tag"];
  if (duration !== undefined) headers.set(DURATION_HEADER, duration);
  if (tag !== undefined) headers.set(TAG_HEADER, tag);
  return headers;
}

/** Returns the strongest role the presented token holds; both lists are always fully compared. */
async function authenticate(
  request: Request,
  writeTokens: readonly string[],
  readTokens: readonly string[],
): Promise<"write" | "read" | null> {
  const presentedToken = /^Bearer (.+)$/.exec(request.headers.get("Authorization") ?? "")?.[1];
  if (presentedToken === undefined) return null;

  const presented = await sha256(presentedToken);
  const canWrite = await matchesAny(presented, writeTokens);
  const canRead = await matchesAny(presented, readTokens);
  if (canWrite) return "write";
  return canRead ? "read" : null;
}

/** Compares against every configured token in constant time, without returning early on a match. */
async function matchesAny(presented: ArrayBuffer, tokens: readonly string[]): Promise<boolean> {
  let authorized = false;
  for (const token of tokens) {
    if (crypto.subtle.timingSafeEqual(presented, await sha256(token))) authorized = true;
  }
  return authorized;
}

async function sha256(value: string): Promise<ArrayBuffer> {
  return crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
}

function text(status: number, body: string): Response {
  return new Response(body, { status });
}
