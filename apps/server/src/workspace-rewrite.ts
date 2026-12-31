import { z } from "zod";

import type { FileSources } from "./workspace-backup-files.ts";
import {
  backupPrefix,
  publishWorkspacePoint,
  verifiedWorkspacePoint,
  retention,
  type BackupBindings,
} from "./workspace-backup.ts";
import { digest } from "./workspace-grant-state.ts";
import { personalColumns, scrubGrants } from "./workspace-redaction.ts";
import { takeSlice } from "./workspace-store-capture.ts";

type Bindings = BackupBindings & FileSources;
type Cut = { seq: number; actors: string[] };
type Row = Record<string, SqlStorageValue>;

async function* list(bucket: R2Bucket, prefix: string, after = "") {
  for (;;) {
    const page = await bucket.list({ prefix, ...(after && { startAfter: after }) });
    for (const item of page.objects) {
      after = item.key;
      yield item;
    }
    if (!page.truncated) return;
    if (!page.objects.length) throw new Error("Incomplete cleanup listing");
  }
}

// The only reader of quarantined points. Verify every original dependency
// before deriving a new signed point with a different approval digest.
async function rewrite(env: Bindings, id: string, key: string, cut: Cut) {
  const { FILES, POINTS, ENVIRONMENT, POINT_SIGNING_KEY } = env;
  const original = await verifiedWorkspacePoint(
    { FILES, POINTS, ENVIRONMENT, POINT_SIGNING_KEY },
    id,
    key,
  );
  const { files, read, environment, digest: prior, ...source } = original;
  if (environment !== env.ENVIRONMENT) throw new Error("Wrong Workspace archive");
  if (source.redactedThrough === cut.seq) return false;
  if ((source.redactedThrough ?? 0) > cut.seq) throw new Error("Workspace erasure superseded");
  const hash = await digest(prior + "/" + cut.seq);
  const pointId =
    hash.slice(0, 8) +
    "-" +
    hash.slice(8, 12) +
    "-4" +
    hash.slice(13, 16) +
    "-8" +
    hash.slice(17, 20) +
    "-" +
    hash.slice(20, 32);
  if (await POINTS.head(backupPrefix(env, id) + pointId + "/manifest")) {
    await verifiedWorkspacePoint(env, id, pointId);
    return true;
  }
  const rows = new Map<string, Row[]>();
  const gone = new Set(cut.actors);
  for (const table of source.tables) {
    const column = personalColumns.get(table.name);
    if (!column) continue;
    const kept: Row[] = [];
    for (let offset = 0; offset < table.rows;) {
      const page = await read(table.name, offset);
      offset += page.length;
      for (const row of page)
        if (
          !gone.has(z.string().nullable().parse(row[column]) ?? "") ||
          (table.name === "task_views" && row.visibility !== "private")
        )
          kept.push(row);
    }
    rows.set(table.name, kept);
    table.rows = kept.length;
  }
  const replaced = await publishWorkspacePoint(
    env,
    {
      ...source,
      pointId,
      redactedThrough: cut.seq,
      grants: scrubGrants(source.grants, cut.actors),
    },
    async (name, offset, room) =>
      (!room && rows.has(name) ? takeSlice(rows.get(name)!.slice(offset)) : undefined) ??
      read(name, offset, room),
  );
  if (JSON.stringify(files) !== JSON.stringify(replaced.files))
    throw new Error("Workspace file inventory changed");
  return true;
}

export async function rewriteHistory(env: Bindings, id: string, cut: Cut) {
  const root = backupPrefix(env, id);
  const history = root + "history/";
  // Resume after the last verified replacement. A lost acknowledgement can
  // only repeat work because replacement IDs are stable for this revision.
  const cursorKey = root + "rewrite/" + cut.seq;
  const cursor = await env.POINTS.get(cursorKey);
  const after = cursor
    ? z
        .string()
        .startsWith(history)
        .parse(await cursor.text())
    : "";
  for await (const item of list(env.POINTS, history, after)) {
    const [time, raw] = item.key.slice(history.length).split("/");
    const key = z.uuid().parse(raw);
    const point = root + key + "/";
    if (
      Date.now() - z.coerce.number().int().positive().parse(time) < retention &&
      (await env.POINTS.head(point + "manifest")) &&
      !(await env.POINTS.head(point + "withdrawn")) &&
      !(await rewrite(env, id, key, cut))
    )
      continue;
    await env.POINTS.delete([point + "manifest", point + "withdrawn", item.key]);
    if (await env.POINTS.head(point + "manifest")) throw new Error("Retained old Workspace point");
    await env.POINTS.put(cursorKey, item.key);
  }
  const pages = root + "pages/";
  for await (const item of list(env.POINTS, pages)) {
    const parts = item.key.slice(pages.length).split("/");
    if (parts.length === 3 && z.coerce.number().int().parse(parts[1]) >= cut.seq) continue;
    await env.POINTS.delete(item.key);
    if (await env.POINTS.head(item.key)) throw new Error("Retained old Workspace slice");
  }
}
