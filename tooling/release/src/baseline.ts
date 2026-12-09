import { z } from "zod";

import { shaSchema, type TargetName } from "./plan.ts";

const bucket = "sigo-release-state";
const key = "production.json";
const baselineSchema = z.object({
  schema: z.literal(1),
  sha: shaSchema,
  versions: z.object({
    relay: z.string().min(1),
    server: z.string().min(1),
    web: z.string().min(1),
  }),
});
const writeResponseSchema = z.object({
  success: z.literal(true),
  result: z.object({ key: z.literal(key) }),
});

export type Baseline = z.infer<typeof baselineSchema>;
export type BaselineQuery =
  | { status: "missing" }
  | { status: "inconsistent"; reason: string }
  | { status: "verified"; record: Baseline };

export function sameVersions(
  previous: Baseline["versions"],
  observed: Partial<Record<TargetName, string>>,
): boolean {
  return (
    previous.relay === observed.relay &&
    previous.server === observed.server &&
    previous.web === observed.web
  );
}

function request(method: "GET" | "PUT", record?: Baseline) {
  const account = process.env["CLOUDFLARE_ACCOUNT_ID"];
  const token = process.env["CLOUDFLARE_API_TOKEN"];
  if (!account || !/^[0-9a-f]{32}$/u.test(account) || !token) {
    throw new Error("Cloudflare account ID and API token are required for the production baseline");
  }
  return fetch(
    `https://api.cloudflare.com/client/v4/accounts/${account}/r2/buckets/${bucket}/objects/${key}`,
    {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(record && { "Content-Type": "application/octet-stream" }),
      },
      ...(record && { body: JSON.stringify(record) }),
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
    },
  );
}

export async function readBaseline(): Promise<BaselineQuery> {
  const response = await request("GET");
  if (response.status === 404) return { status: "missing" };
  if (!response.ok)
    throw new Error(`Reading the production baseline failed (HTTP ${response.status})`);
  const body: unknown = await response.json().catch(() => null);
  const parsed = baselineSchema.safeParse(body);
  if (!parsed.success)
    return { status: "inconsistent", reason: "Invalid production baseline record" };
  return { status: "verified", record: parsed.data };
}

export async function writeBaseline(record: Baseline): Promise<void> {
  const response = await request("PUT", record);
  const body: unknown = response.ok ? await response.json() : null;
  if (!writeResponseSchema.safeParse(body).success) {
    throw new Error(`Writing the production baseline failed (HTTP ${response.status})`);
  }
}
