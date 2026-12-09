import { createHash } from "node:crypto";

import { z } from "zod";

import { accountRequest, deploymentsSchema, type Deployments } from "./cloudflare.ts";
import { shaSchema, type TargetName } from "./plan.ts";

const key = "production.json";
const objects = "r2/buckets/sigo-release-state/objects";
const path = `${objects}/${key}`;
const listResponseSchema = z.object({
  success: z.literal(true),
  result: z.array(z.object({ key: z.string() })),
});
const versionsSchema = z.object({
  relay: z.string().min(1),
  server: z.string().min(1),
  web: z.string().min(1),
});
const baselineSchema = z.object({
  schema: z.literal(2),
  sha: shaSchema,
  deployments: deploymentsSchema,
});
const writeResponseSchema = z.object({
  success: z.literal(true),
  result: z.object({ key: z.literal(key) }),
});

export type Baseline = z.infer<typeof baselineSchema>;
export type Versions = z.infer<typeof versionsSchema>;
export type BaselineQuery =
  | { status: "missing"; revision: null }
  | { status: "inconsistent"; reason: string; revision: string }
  | { status: "verified"; record: Baseline; revision: string };

export function versionsOf(deployments: Deployments): Versions {
  return {
    relay: deployments.relay.version,
    server: deployments.server.version,
    web: deployments.web.version,
  };
}

export function sameDeployments(left: Deployments | null, right: Deployments | null): boolean {
  // All records are normalized by deploymentsSchema.
  return JSON.stringify(left) === JSON.stringify(right);
}

export function sameVersions(
  previous: Versions,
  observed: Partial<Record<TargetName, string>>,
): boolean {
  return (
    previous.relay === observed.relay &&
    previous.server === observed.server &&
    previous.web === observed.web
  );
}

export async function readBaseline(token?: string): Promise<BaselineQuery> {
  const response = await accountRequest(path, "GET", undefined, token);
  if (response.status === 404) {
    await response.body?.cancel();
    const list = await accountRequest(`${objects}?prefix=${key}`, "GET", undefined, token);
    if (!list.ok)
      throw new Error(
        `The production release state bucket could not be read (HTTP ${list.status})`,
      );
    const { result } = listResponseSchema.parse(await list.json());
    if (result.some((object) => object.key === key)) {
      throw new Error("The production baseline changed during the record read");
    }
    return { status: "missing", revision: null };
  }
  if (!response.ok)
    throw new Error(`Reading the production baseline failed (HTTP ${response.status})`);
  const body = await response.text();
  const revision = createHash("sha256").update(body).digest("hex");
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    return { status: "inconsistent", reason: "Invalid production baseline record", revision };
  }
  const parsed = baselineSchema.safeParse(value);
  if (!parsed.success)
    return {
      status: "inconsistent",
      reason: "Invalid or legacy production baseline record",
      revision,
    };
  return { status: "verified", record: parsed.data, revision };
}

export async function writeBaseline(record: Baseline): Promise<void> {
  const response = await accountRequest(path, "PUT", JSON.stringify(record));
  const body: unknown = response.ok ? await response.json() : null;
  if (!writeResponseSchema.safeParse(body).success) {
    throw new Error(`Writing the production baseline failed (HTTP ${response.status})`);
  }
}
