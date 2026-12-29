import { createHash } from "node:crypto";

import { z } from "zod";

import { accountRequest, deploymentsSchema, type Deployments } from "./cloudflare.ts";
import { shaSchema, shasSchema, type ReleaseEnvironment } from "./plan.ts";

const key = "production.json";
const objects = "r2/buckets/sigo-release-state/objects";
const listResponseSchema = z.object({
  success: z.literal(true),
  result: z.array(z.object({ key: z.string() })),
});
export const versionsSchema = z.object({
  relay: z.string().min(1),
  server: z.string().min(1),
  web: z.string().min(1),
});
const baselineSchema = z.object({
  schema: z.literal(3),
  shas: shasSchema,
  deployments: deploymentsSchema,
});
const verifiedVersionsSchema = z.strictObject({ shas: shasSchema, versions: versionsSchema });
/** Records from before Web had a release of its own: one commit for all three Workers. */
const sharedShaSchema = z
  .strictObject({ sha: shaSchema, versions: versionsSchema })
  .transform(({ sha, versions }) => ({ shas: { service: sha, web: sha }, versions }));
const sharedRecordSchema = z
  .strictObject({
    schema: z.literal(1),
    active: sharedShaSchema.nullable(),
    previous: sharedShaSchema.nullable(),
    restoring: z.enum(["active", "previous"]).nullable(),
  })
  .transform((record) => ({ ...record, schema: 2 as const }));
const currentRecordSchema = z.union([
  z.strictObject({
    schema: z.literal(2),
    active: verifiedVersionsSchema,
    previous: verifiedVersionsSchema.nullable(),
    restoring: z.enum(["active", "previous"]).nullable(),
  }),
  z.strictObject({
    schema: z.literal(2),
    active: z.null(),
    previous: z.null(),
    restoring: z.null(),
  }),
]);
const rollbackRecordSchema = z.union([
  currentRecordSchema,
  sharedRecordSchema.pipe(currentRecordSchema),
]);

export type Baseline = z.infer<typeof baselineSchema>;
export type VerifiedVersions = z.infer<typeof verifiedVersionsSchema>;
export type RollbackRecord = z.infer<typeof rollbackRecordSchema>;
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

export function sameVersions(previous: Versions, observed: Versions): boolean {
  return (
    previous.relay === observed.relay &&
    previous.server === observed.server &&
    previous.web === observed.web
  );
}

async function readRecord(object: string, label: string, token?: string) {
  const response = await accountRequest(`${objects}/${object}`, "GET", undefined, token);
  if (response.status === 404) {
    await response.body?.cancel();
    const list = await accountRequest(`${objects}?prefix=${object}`, "GET", undefined, token);
    if (!list.ok)
      throw new Error(
        `The production release state bucket could not be read (HTTP ${list.status})`,
      );
    const { result } = listResponseSchema.parse(await list.json());
    if (result.some(({ key }) => key === object)) {
      throw new Error(`The ${label} changed during the record read`);
    }
    return null;
  }
  if (!response.ok) throw new Error(`Reading the ${label} failed (HTTP ${response.status})`);
  return response.text();
}

export async function readBaseline(token?: string): Promise<BaselineQuery> {
  const body = await readRecord(key, "production baseline", token);
  if (body === null) return { status: "missing", revision: null };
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

async function writeRecord(object: string, label: string, record: Baseline | RollbackRecord) {
  const response = await accountRequest(`${objects}/${object}`, "PUT", JSON.stringify(record));
  const writeResponseSchema = z.object({
    success: z.literal(true),
    result: z.object({ key: z.literal(object) }),
  });
  const body: unknown = response.ok ? await response.json() : null;
  if (!writeResponseSchema.safeParse(body).success) {
    throw new Error(`Writing the ${label} failed (HTTP ${response.status})`);
  }
}

export function writeBaseline(record: Baseline): Promise<void> {
  return writeRecord(key, "production baseline", record);
}

export async function readRollbackRecord(env: ReleaseEnvironment, token?: string) {
  const body = await readRecord(`rollback-${env}.json`, `${env} rollback record`, token);
  return body === null ? null : rollbackRecordSchema.parse(JSON.parse(body));
}

export function writeRollbackRecord(env: ReleaseEnvironment, record: RollbackRecord) {
  return writeRecord(`rollback-${env}.json`, `${env} rollback record`, record);
}
