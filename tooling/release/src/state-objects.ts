// Conditional access to the release state bucket. Only the S3 API of R2 documents atomic conditional writes,
// so the lock uses it with the credentials that Cloudflare derives from an API token.
import { createHash, createHmac } from "node:crypto";

import { z } from "zod";

import { accountId, accountRequest } from "./cloudflare.ts";

const BUCKET = "sigo-release-state";
const REGION = "auto";

export interface S3Credentials {
  readonly id: string;
  readonly secret: string;
}

interface S3Request {
  readonly method: "GET" | "PUT" | "DELETE";
  readonly url: URL;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
}

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const hmac = (key: string | Buffer, value: string) =>
  createHmac("sha256", key).update(value).digest();

/** AWS Signature Version 4 for a request without a query string. */
export function signS3(
  { method, url, headers = {}, body = "" }: S3Request,
  { id, secret }: S3Credentials,
  region: string,
  now: Date,
): Record<string, string> {
  const time = now.toISOString().replace(/[-:]|\.\d{3}/gu, "");
  const day = time.slice(0, 8);
  const payload = sha256(body);
  const signed: Record<string, string> = {
    ...headers,
    host: url.host,
    "x-amz-content-sha256": payload,
    "x-amz-date": time,
  };
  const names = Object.keys(signed).sort();
  const canonical = [
    method,
    url.pathname,
    "",
    ...names.map((name) => `${name}:${signed[name]}`),
    "",
    names.join(";"),
    payload,
  ].join("\n");
  const scope = `${day}/${region}/s3/aws4_request`;
  const key = [region, "s3", "aws4_request"].reduce(hmac, hmac(`AWS4${secret}`, day));
  const signature = createHmac("sha256", key)
    .update(["AWS4-HMAC-SHA256", time, scope, sha256(canonical)].join("\n"))
    .digest("hex");
  const { host: _host, ...sent } = signed;
  return {
    ...sent,
    Authorization: `AWS4-HMAC-SHA256 Credential=${id}/${scope}, SignedHeaders=${names.join(";")}, Signature=${signature}`,
  };
}

const verifyResponse = z.object({
  success: z.literal(true),
  result: z.object({ id: z.string().min(1), status: z.literal("active") }),
});

/** The access key is the ID of the API token, and the secret is the SHA-256 of its value. */
async function credentials(token: string): Promise<S3Credentials> {
  // A token belongs to the account or to a person, and each kind has its own endpoint.
  const own = await accountRequest("tokens/verify", "GET", undefined, token);
  const response = own.ok
    ? own
    : await fetch("https://api.cloudflare.com/client/v4/user/tokens/verify", {
        headers: { Authorization: `Bearer ${token}` },
        redirect: "error",
        signal: AbortSignal.timeout(20_000),
      });
  if (!response.ok)
    throw new Error(`Cloudflare did not verify the release token (HTTP ${response.status})`);
  return { id: verifyResponse.parse(await response.json()).result.id, secret: sha256(token) };
}

/** Returns a function that requests objects of the release state bucket. */
export async function stateObjects(token = process.env["CLOUDFLARE_API_TOKEN"]) {
  if (!token) throw new Error("A Cloudflare API token is required");
  const keys = await credentials(token);
  return (
    method: S3Request["method"],
    object: string,
    options: { headers?: Record<string, string>; body?: string } = {},
  ) => {
    const url = new URL(
      `https://${accountId()}.r2.cloudflarestorage.com/${BUCKET}/${encodeURIComponent(object)}`,
    );
    return fetch(url, {
      method,
      headers: signS3({ method, url, ...options }, keys, REGION, new Date()),
      ...(options.body && { body: options.body }),
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
    });
  };
}
