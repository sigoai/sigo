import { z } from "zod";

import {
  backupPrefix,
  day,
  retention,
  verifiedWorkspacePoint,
  type BackupBindings,
  type VerifiedWorkspacePoint,
} from "./workspace-backup.ts";
import { ArchiveReadFailure } from "./workspace-file-archive.ts";
import { CAPTURE_LIMIT_MS } from "./workspace-store-capture.ts";

const minute = 60000;
const PATIENT_CAPTURE_LIMIT_MS = 10_000;
const record = z.strictObject({ pointId: z.uuid(), capturedAt: z.int().positive() });
const status = record.extend({ cursor: z.string() });

// Every interval pins all tables, including idle rooms. Each manifest is its own
// consolidated baseline, so expiring one can never break a later point.
export async function auditHistory(env: BackupBindings, id: string) {
  const root = backupPrefix(env, id);
  const last = await env.POINTS.get(root + "status");
  const prior = last ? status.parse(await last.json()) : null;
  const cursor = prior?.cursor ?? "";
  const prefix = root + "history/";
  const oldest = await env.POINTS.list({ prefix, limit: 16 });
  for (const item of oldest.objects) {
    const [timestamp, key] = item.key.slice(prefix.length).split("/");
    if (Date.now() - z.coerce.number().int().positive().parse(timestamp) < retention) break;
    const point = root + z.uuid().parse(key) + "/";
    await env.POINTS.delete([point + "manifest", point + "withdrawn", item.key]);
  }
  // At midnight the next point starts a new content-addressed page set.
  // Keep a set until even the latest possible reference is outside retention.
  const daily = root + "pages/";
  const batch = await env.POINTS.list({ prefix: daily, limit: 1000 });
  const expired = batch.objects.filter((obj) => {
    const epoch = z.coerce
      .number()
      .int()
      .nonnegative()
      .parse(obj.key.slice(daily.length).split("/")[0]);
    return (epoch + 1) * day + retention <= Date.now();
  });
  if (expired.length) await env.POINTS.delete(expired.map((obj) => obj.key));
  // Recheck a rotating window in addition to every restore and publication.
  const page = await env.POINTS.list({ prefix, limit: 2, ...(cursor && { startAfter: cursor }) });
  let next = "";
  for (const obj of page.objects) {
    const key = z.uuid().parse(obj.key.split("/").at(-1));
    try {
      await verifiedWorkspacePoint(env, id, key);
    } catch (error) {
      // The scheduler records unavailable coverage and retries the same audit page next time.
      if (error instanceof ArchiveReadFailure) throw error;
      await env.POINTS.put(root + key + "/withdrawn", "1");
      console.error("Workspace recovery point withdrawn", { id, key });
    }
    next = obj.key;
  }
  const updated = page.truncated ? next : "";
  if (prior && updated !== cursor)
    await env.POINTS.put(root + "status", JSON.stringify({ ...prior, cursor: updated }));
}

export async function refreshCoverage(
  env: BackupBindings,
  id: string,
  createdAt: number,
  capture: (limit: number) => Promise<VerifiedWorkspacePoint | null>,
) {
  const root = backupPrefix(env, id);
  const last = await env.POINTS.get(root + "status");
  const prior = last ? status.parse(await last.json()) : null;
  const since = prior?.capturedAt ?? createdAt;
  const attempt = (limit: number) =>
    capture(limit).catch((error: unknown) => {
      console.error("Workspace capture failed", { workspaceId: id, error: String(error) });
      return null;
    });
  // A large or busy Workspace may not fit in the short pause of writes. A longer one delays only the answer to an
  // edit, which the app keeps and shows. Without a point the Workspace cannot be recovered at all.
  const point = (await attempt(CAPTURE_LIMIT_MS)) ?? (await attempt(PATIENT_CAPTURE_LIMIT_MS));
  const gap = (point?.capturedAt ?? Date.now()) - since;
  const state =
    gap >= 15 * minute ? "incident" : gap >= 10 * minute ? "alert" : point ? "protected" : "retry";
  if (state === "incident" || state === "alert") {
    const event = { workspaceId: id, since, detectedAt: Date.now(), state };
    console.error("Workspace backup coverage gap", event);
    await env.POINTS.put(root + state + "s/" + since, JSON.stringify(event), {
      onlyIf: { etagDoesNotMatch: "*" },
    });
  }
  // Persist the independently verified point before the rotating history audit.
  // A long audit can exhaust the invocation budget after publication.
  const cursor = prior?.cursor ?? "";
  if (point) {
    if (point.workspaceId !== id) throw new Error("Wrong Workspace coverage");
    await env.POINTS.put(
      root + "status",
      JSON.stringify({ pointId: point.pointId, capturedAt: point.capturedAt, cursor }),
    );
  }
  return { state, ready: !!point && state !== "incident", capturedAt: point?.capturedAt ?? since };
}
