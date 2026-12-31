import { z } from "zod";

import type { GrantNamespace } from "./workspace-admission.ts";
import type { FileSources } from "./workspace-backup-files.ts";
import { refreshCoverage } from "./workspace-backup-scheduler.ts";
import {
  backupPrefix,
  day,
  type BackupBindings,
  type VerifiedWorkspacePoint,
} from "./workspace-backup.ts";
import { sealWorkspaceFiles } from "./workspace-file-archive.ts";
import type { RecoveryBindings } from "./workspace-recovery.ts";
import { rewriteHistory } from "./workspace-rewrite.ts";
type Bindings = BackupBindings &
  FileSources &
  RecoveryBindings & { WORKSPACE_GRANTS: GrantNamespace };
const decision = z.object({
  id: z.string().regex(/^[\w-]{1,128}$/),
  decidedAt: z.int().positive(),
});

// Delete a bounded amount per pass. Never acknowledge a locked object, a
// truncated listing, or a write that raced with deletion.
async function empty(bucket: R2Bucket, prefix: string) {
  for (let i = 0; i < 32; i++) {
    const page = await bucket.list({ prefix, limit: 1000 });
    if (!page.objects.length && !page.truncated) return;

    const first = page.objects[0];
    if (!first) break;
    await bucket.delete(page.objects.map((item) => item.key));
    if (await bucket.head(first.key)) break;
  }
  throw new Error("Workspace archive cleanup incomplete");
}

async function erase(env: Bindings, { id, decidedAt }: z.infer<typeof decision>) {
  const prefix = backupPrefix(env, id);
  const key = "erasure/" + prefix.slice(0, -1);
  const journal = env.WORKSPACE_GRANTS.getByName(id);
  const previous = await env.POINTS.get(key);
  const receipt = previous
    ? z.object({ verifiedAt: z.int(), decidedAt: z.int() }).safeParse(await previous.json())
    : null;
  await sealWorkspaceFiles(env, id, (scope) => journal.confirmedPurge(scope));
  const outstanding = await env.DB.prepare(
    "SELECT 1 FROM workspace_cleanup_deliveries WHERE workspace_id=?",
  )
    .bind(id)
    .first();
  const late =
    outstanding ||
    (await env.FILES.list({ prefix, limit: 1 })).objects.length ||
    (await env.POINTS.list({ prefix, limit: 1 })).objects.length;
  if (!late && receipt?.success && receipt.data.decidedAt === decidedAt)
    return receipt.data.verifiedAt - decidedAt <= day;
  await env.POINTS.put(key, JSON.stringify({ state: "pending", decidedAt }));
  await env.POINTS.delete("departure/" + prefix.slice(0, -1));
  await empty(env.POINTS, prefix);
  await empty(env.FILES, prefix);
  if (outstanding) throw new Error("Workspace branches awaiting cleanup");
  const verifiedAt = Date.now();
  await env.POINTS.put(key, JSON.stringify({ state: "verified", decidedAt, verifiedAt }));
  return verifiedAt - decidedAt <= day;
}

// The permanent D1 decision is also the durable retry address. Neither an
// expired manifest nor a missing Workspace row is evidence of deletion.
export async function sweepErasures(env: Bindings) {
  const db = env.DB.withSession("first-primary");
  let cursor = "";
  let ready = true;
  for (;;) {
    const rows = await db
      .prepare(
        "SELECT workspace_id id,decided_at decidedAt FROM workspace_purges WHERE workspace_id>? ORDER BY workspace_id LIMIT 100",
      )
      .bind(cursor)
      .all();
    const batch = decision.array().parse(rows.results);
    for (const item of batch) {
      cursor = item.id;
      try {
        if (await erase(env, item)) continue;
      } catch {
        // Retain the original deadline across failed attempts.
      }
      ready = false;
      console.error("Workspace erasure requires attention", {
        id: item.id,
        decidedAt: item.decidedAt,
        overdue: Date.now() - item.decidedAt > day,
      });
    }
    if (batch.length < 100) return ready;
  }
}

// A private View can also occur in a receipt or a change page shared by
// thousands of points. Replace the affected archive with a fresh signed cut.
// Workspace-owned files remain protected independently of Account membership.
export async function refreshAfterDeparture(
  env: Bindings,
  id: string,
  createdAt: number,
  capture: (limit: number) => Promise<VerifiedWorkspacePoint | null>,
) {
  const journal = env.WORKSPACE_GRANTS.getByName(id);
  const cut = await journal.backupCut(id);
  if (!cut) return refreshCoverage(env, id, createdAt, capture);
  const root = backupPrefix(env, id);
  const marker = "departure/" + root.slice(0, -1);
  const last = await env.POINTS.get(marker);
  if (last && z.object({ seq: z.int() }).parse(await last.json()).seq === cut.seq)
    return refreshCoverage(env, id, createdAt, capture);
  try {
    if (
      await env.DB.prepare("SELECT 1 FROM workspace_cleanup_deliveries WHERE workspace_id=?")
        .bind(id)
        .first()
    )
      throw new Error("Workspace roster cleanup pending");
    for (const binding of cut.bindings)
      await env.WORKSPACE_STORE.getByName(binding).scrubAccounts(id);
    await rewriteHistory(env, id, cut);
    await env.POINTS.delete(root + "status");
    const health = await refreshCoverage(env, id, cut.decidedAt, capture);
    if (!(await env.POINTS.head(root + "status")) || (await journal.backupCut(id))?.seq !== cut.seq)
      throw new Error("Workspace replacement point unavailable");
    const verifiedAt = Date.now();
    await env.POINTS.put(
      marker,
      JSON.stringify({ seq: cut.seq, decidedAt: cut.decidedAt, verifiedAt }),
    );
    await env.POINTS.delete(root + "rewrite/" + cut.seq);
    if (verifiedAt - cut.decidedAt > day) throw new Error("Workspace erasure overdue");
    return health;
  } catch {
    console.error("Workspace Account cleanup requires attention", { id, decidedAt: cut.decidedAt });
    throw new Error("Workspace Account cleanup incomplete");
  }
}
