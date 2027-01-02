import { z } from "zod";

import type { FileSources } from "./workspace-backup-files.ts";
import { withSweepLease } from "./workspace-backup-lease.ts";
import { auditHistory, refreshCoverage } from "./workspace-backup-scheduler.ts";
import { publishWorkspacePoint, type BackupBindings } from "./workspace-backup.ts";
import { sweepErasures, refreshAfterDeparture } from "./workspace-erasure.ts";
import type { WorkspaceGrants } from "./workspace-grants.ts";
import type { RecoveryBindings } from "./workspace-recovery.ts";

interface Bindings extends BackupBindings, FileSources, RecoveryBindings {
  WORKSPACE_GRANTS: DurableObjectNamespace<WorkspaceGrants>;
  READINESS: R2Bucket;
}

async function capture(env: Bindings, id: string, limit?: number) {
  const cut = await env.WORKSPACE_GRANTS.getByName(id).backupCut(id);
  const source = await env.WORKSPACE_GRANTS.getByName(id).capture(id, limit);
  if (!source || source.workspaceId !== id) return null;

  return publishWorkspacePoint(
    env,
    cut ? { ...source, redactedThrough: cut.seq } : source,
    async (name, offset, roomId) => {
      const object = roomId
        ? env.COLLAB_ROOM.getByName(source.bindingId + "/" + roomId)
        : env.WORKSPACE_STORE.getByName(source.bindingId);
      return object.readRecoverySlice(source.pointId, name, offset);
    },
  );
}

const workspace = z.object({
  id: z.string().regex(/^[\w-]{1,128}$/),
  createdAt: z.int().positive(),
});

async function sweep(env: Bindings) {
  let ready = await sweepErasures(env);
  const seen = new Set<string>();
  let capturedAt = Date.now();
  let cursor = "";
  const db = env.DB.withSession("first-primary");
  for (;;) {
    const result = await db
      .prepare("SELECT id,created_at createdAt FROM workspaces WHERE id>? ORDER BY id LIMIT 100")
      .bind(cursor)
      .all();
    const batch = workspace.array().parse(result.results);
    for (const { id, createdAt } of batch) {
      cursor = id;
      seen.add(id);
      try {
        const health = await refreshAfterDeparture(env, id, createdAt, (limit) =>
          capture(env, id, limit),
        );
        capturedAt = Math.min(capturedAt, health.capturedAt);
        ready &&= health.ready;
      } catch {
        ready = false;
        console.error("Workspace backup verification unavailable", { id });
      }
    }
    if (batch.length < 100) break;
  }
  // A damaged D1 registry must not silently remove an existing Workspace
  // from monitoring. Only an independent erasure marker retires its scope.
  const prefix = "v1/" + env.ENVIRONMENT + "/";
  let after = "";
  for (;;) {
    const page = await env.POINTS.list({
      prefix,
      delimiter: "/",
      ...(after && { cursor: after }),
    });
    for (const root of page.delimitedPrefixes) {
      const id = workspace.shape.id.parse(root.slice(prefix.length, -1));
      if (seen.has(id) || (await env.FILES.head("sealed/" + root.slice(0, -1)))) continue;
      ready = false;
      seen.add(id);
      await refreshCoverage(env, id, 0, async () => null);
    }
    if (!page.truncated) break;
    after = page.cursor;
  }
  // Only the fresh point and the complete Workspace inventory determine current
  // coverage. Keep the lease through the historical audit so its cursor cannot race.
  const report = (complete: boolean) =>
    env.READINESS.put(
      "coverage.json",
      JSON.stringify({ environment: env.ENVIRONMENT, ready: complete, capturedAt }),
    );
  await report(ready);
  for (const id of seen) {
    try {
      await auditHistory(env, id);
    } catch (error) {
      if (ready) await report(false);
      throw error;
    }
  }
}

// A private service binding can request a first point, never content, overwrite
// or deletion. The scheduler independently reads the primary registry.
export default {
  async fetch(request: Request, env: Bindings) {
    if (request.method !== "POST" || new URL(request.url).pathname !== "/baseline")
      return new Response(null, { status: 404 });
    try {
      const id = workspace.shape.id.parse(await request.text());
      if (await env.WORKSPACE_GRANTS.getByName(id).backupCut(id))
        return new Response(null, { status: 409 });
      await env.WORKSPACE_STORE.getByName(id).prepareInitialBaseline(id);
      const point = await capture(env, id);
      if (point) {
        await env.POINTS.put(
          "v1/" + env.ENVIRONMENT + "/" + id + "/status",
          JSON.stringify({ pointId: point.pointId, capturedAt: point.capturedAt, cursor: "" }),
          { onlyIf: { etagDoesNotMatch: "*" } },
        );
        return new Response(point.pointId);
      }
    } catch {
      console.error("Workspace baseline unavailable");
    }
    return new Response(null, { status: 503 });
  },
  async scheduled(_controller: ScheduledController, env: Bindings) {
    if (!(await withSweepLease(env.READINESS, () => sweep(env))))
      console.warn("Workspace backup sweep skipped, the one before it still runs");
  },
};
