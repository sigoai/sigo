import { z } from "zod";

import { accountRequest } from "./cloudflare.ts";
import { shaSchema } from "./plan.ts";

export const profiles = ["small", "full", "capacity", "release"] as const;
export type Profile = (typeof profiles)[number];
const day = 86_400_000;
const freshness = { small: 7, full: 31, capacity: 90, release: 7 };
export const bucket = "r2/buckets/sigo-workspace-drills/objects/";
export function key(profile: Profile, candidate: string) {
  return profile === "release" ? "release-" + shaSchema.parse(candidate) : profile;
}

const positive = z.int().positive();
const digest = z.string().regex(/^[a-f0-9]{64}$/u);
const client = z.strictObject({
  read: positive,
  write: positive,
  reconnect: positive,
  receipt: digest,
});
const stages = z.strictObject({
  point: positive,
  damage: positive,
  detected: positive,
  reported: positive,
  approved: positive,
  frozen: positive,
  built: positive,
  switched: positive,
  opened: positive,
  restored: positive,
  id: z.uuid(),
  pointDigest: digest,
  operator: z.uuid(),
  approver: z.uuid(),
  approvalReceipt: digest,
  integrityReceipt: digest,
  denialReceipt: digest,
  unauthorized: z.literal(0),
  replayed: z.literal(0),
  unexplained: z.literal(0),
  web: client,
  desktop: client,
  cli: client,
  control: z.strictObject({
    start: positive,
    end: positive,
    writes: positive.min(2),
    observed: positive,
    maxGapMs: positive.max(30000),
    receipt: digest,
  }),
});
function measure(item: z.infer<typeof stages>) {
  const alarm = Math.min(item.reported, item.detected);
  const times = [item.web, item.desktop, item.cli].flatMap((c) => [c.read, c.write, c.reconnect]);
  const verified = Math.max(...times);
  const metrics = {
    rpo: item.damage - item.point,
    rto: verified - alarm,
    detectionDelay: item.detected - item.damage,
    rollback: item.damage - item.restored,
    impact: item.frozen - item.point,
  };
  const sequence = [
    item.control.start,
    item.point,
    item.damage,
    alarm,
    item.approved,
    item.frozen,
    item.built,
    item.switched,
    item.opened,
    Math.min(...times),
    verified,
    item.control.end,
  ];
  if (
    sequence.some((time, i) => time < (sequence[i - 1] ?? 0)) ||
    Math.max(item.detected, item.reported) > verified ||
    item.restored > item.damage ||
    item.restored < item.point ||
    metrics.rpo > 900000 ||
    metrics.rto > 7200000 ||
    (item.control.writes + 1) * item.control.maxGapMs < item.control.end - item.control.start
  )
    throw new Error(
      "Workspace recovery drill timing invalid. Check incident, control and client clocks.",
    );
  return metrics;
}
const incident = stages.transform((item) => ({ ...item, metrics: measure(item) }));
const small = z.strictObject({ write: incident });
const full = small.extend({
  migration: incident,
  empty: incident,
  d1: incident,
  file: incident,
  revocation: incident,
  cursor: incident,
  offline: incident,
  undo: stages
    .extend({ undoReceipt: digest })
    .transform((item) => ({ ...item, metrics: measure(item) })),
});
export const scaleSchema = z.strictObject({ rows: positive, rooms: positive, bytes: positive });
const reportSchema = z.strictObject({
  schema: z.literal(1),
  seed: z.int().nonnegative(),
  scale: scaleSchema,
  limits: scaleSchema,
  deleted: positive,
  purged: positive,
  purgeReceipt: digest,
  barrierMs: z.number().nonnegative().lt(1000),
  captureP99Ms: z.number().nonnegative().lt(250),
  protectedGapMs: positive.max(900000),
  format: z.literal(1),
  cleanupReceipt: digest,
  incidents: z.union([small, full]),
  environment: z.literal("isolated-staging"),
  profile: z.enum(profiles),
  candidate: shaSchema,
  run: z.uuid(),
  completed: z.int().positive(),
});

export function checkReport(raw: unknown, profile: Profile, candidate: string, now = Date.now()) {
  const parsed = reportSchema.safeParse(raw);
  if (
    !parsed.success ||
    parsed.data.profile !== profile ||
    (profile === "release" && parsed.data.candidate !== candidate) ||
    parsed.data.completed > now ||
    now - parsed.data.completed > freshness[profile] * day
  )
    throw new Error(
      "Workspace recovery drill missing or invalid. Rerun " + profile + " in isolated staging.",
    );
  const report = parsed.data;
  const cases = Object.values(report.incidents);
  if (
    report.deleted > report.purged ||
    report.purged > report.completed ||
    report.purged - report.deleted > day ||
    cases.some(
      (item) =>
        item.control.end > report.completed || item.control.start < now - freshness[profile] * day,
    ) ||
    (profile === "capacity" && JSON.stringify(report.scale) !== JSON.stringify(report.limits))
  )
    throw new Error(
      "Workspace recovery drill invalid. Verify capacity, deletion and capture measurements.",
    );
  if (
    (profile === "small") !== !("undo" in report.incidents) ||
    new Set(cases.map((item) => item.id)).size !== cases.length ||
    cases.some(
      (item) => item.operator === item.approver || item.control.writes !== item.control.observed,
    )
  )
    throw new Error(
      "Workspace recovery drill incomplete. Reconcile approvals, incidents and control writes.",
    );
  return report;
}

export async function requireWorkspaceDrills(candidate: string, token: string) {
  const policy = await accountRequest(bucket + "limits", "GET", undefined, token);
  const limits = scaleSchema.safeParse(policy.ok ? await policy.json() : null);
  if (!limits.success)
    throw new Error(
      "Workspace recovery drill capacity policy missing. Verify the approved limits.",
    );
  await Promise.all(
    profiles.map(async (profile) => {
      const response = await accountRequest(
        bucket + key(profile, candidate),
        "GET",
        undefined,
        token,
      );
      const pointer = z
        .strictObject({ run: z.uuid() })
        .safeParse(response.ok ? await response.json() : null);
      if (!pointer.success)
        throw new Error(
          "Workspace recovery drill unavailable. Rerun " + profile + " in isolated staging.",
        );
      const archive = await accountRequest(
        bucket + "archive-" + pointer.data.run,
        "GET",
        undefined,
        token,
      );
      const report = checkReport(archive.ok ? await archive.json() : null, profile, candidate);
      if (report.run !== pointer.data.run)
        throw new Error("Workspace recovery drill archive changed. Reconcile run IDs.");
      if (JSON.stringify(report.limits) !== JSON.stringify(limits.data))
        throw new Error("Workspace recovery drill capacity policy changed. Rerun the drills.");
    }),
  );
}
