import type { ExplainerSearchHit, ExplainerThumbnailWidth } from "@sigo/explainers/contract";
import {
  encodeThumbnail,
  extractExplainerText,
  searchExplainerIndex,
  type ExplainerWorkspaceCopy,
} from "@sigo/explainers/server";
import type { SqliteExecutor } from "@sigo/sqlite-store";
import type { WorkspaceContentModule, WorkspaceStoreKernel } from "@sigo/workspaces/server";
import { z } from "zod";

import {
  changeWorkspaceExplainerCopy,
  publishWorkspaceExplainerCopy,
  readWorkspaceExplainerEntries,
  stageWorkspaceExplainerCopy,
} from "./workspace-explainer-sharing.ts";

const COPY_CLEANUP_ALARM = "explainer-copy-cleanup";
const retryDelay = 30_000;
const copyPrefix = (workspaceId: string) => `workspace-copies/${workspaceId}/`;
const entryPrefix = (workspaceId: string, entryId: string) =>
  `${copyPrefix(workspaceId)}${entryId}/`;

async function purgePrefix(bucket: R2Bucket, prefix: string): Promise<void> {
  for (;;) {
    const { objects } = await bucket.list({ prefix, limit: 1000 });
    if (!objects.length) return;
    await bucket.delete(objects.map(({ key }) => key));
  }
}

export function workspaceCopyLifecycle(
  bucket: R2Bucket | undefined,
): Pick<WorkspaceContentModule, "onAlarm" | "hooks"> {
  if (!bucket) return {};
  return {
    onAlarm: async (ctx) => {
      const entries = z
        .array(z.object({ id: z.uuid() }))
        .parse(
          ctx.store.all(
            "SELECT entry_id AS id FROM wsx_explainer_copies WHERE removed = 1 LIMIT 32",
          ),
        );
      if (!entries.length) return;
      await ctx.scheduleAlarm(COPY_CLEANUP_ALARM, ctx.now + retryDelay);
      for (const { id } of entries) {
        await purgePrefix(bucket, entryPrefix(ctx.workspaceId, id));
        ctx.store.run("DELETE FROM wsx_explainer_copies WHERE entry_id = ? AND removed = 1", id);
      }
    },
    hooks: {
      onWorkspacePurged: (ctx) => purgePrefix(bucket, copyPrefix(ctx.workspaceId)),
    },
  };
}

export async function retainWorkspaceExplainer(
  kernel: WorkspaceStoreKernel,
  bucket: R2Bucket | undefined,
  authorId: string,
  copy: ExplainerWorkspaceCopy,
): Promise<void> {
  if (!bucket) throw new Error("Explainer content storage is unavailable");
  let staged = false;
  const { workspaceId, entryId, version, objectKey, desktopKey, phoneKey } = copy;
  await kernel.writeSystemContent(
    (ctx) => {
      staged = stageWorkspaceExplainerCopy(ctx, authorId, copy);
    },
    { allowDeleted: true },
  );
  if (!staged) return;
  const prefix = entryPrefix(workspaceId, entryId);
  const source = await bucket.get(objectKey);
  if (!source) throw new Error("Could not read the selected Explainer version");
  const html = await source.text();
  const body = extractExplainerText(html);
  const [storedHtml, desktop, phone] = await Promise.allSettled([
    bucket.put(`${prefix}body.html`, html),
    copyThumbnail(bucket, desktopKey, `${prefix}desktop.png`),
    copyThumbnail(bucket, phoneKey, `${prefix}phone.png`),
  ]);
  if (
    storedHtml.status === "rejected" ||
    !storedHtml.value ||
    desktop.status === "rejected" ||
    phone.status === "rejected"
  )
    throw new Error("Could not store the Explainer copy");
  const bytes = storedHtml.value.size + desktop.value + phone.value;
  let finalized = false;
  await kernel.writeSystemContent(
    (ctx) => {
      finalized = publishWorkspaceExplainerCopy(ctx, entryId, version, {
        body,
        bytes,
        desktop: desktop.value > 0 ? 1 : 0,
        phone: phone.value > 0 ? 1 : 0,
      });
    },
    { allowDeleted: true },
  );
  if (!finalized && !kernel.getWorkspaceId()) await purgePrefix(bucket, prefix);
}

async function copyThumbnail(
  bucket: R2Bucket,
  source: string | undefined,
  destination: string,
): Promise<number> {
  if (!source) return 0;
  const thumbnail = await bucket.get(source);
  if (!thumbnail) throw new Error("Could not read the selected Explainer preview");
  const stored = await bucket.put(destination, thumbnail.body);
  if (!stored) throw new Error("Could not store the Explainer preview");
  return stored.size;
}

export async function changeRetainedExplainer(
  kernel: WorkspaceStoreKernel,
  accountId: string,
  entryId: string,
  change: { projectId: string | null } | { remove: true },
): Promise<boolean> {
  let changed = false;
  await kernel.writeSystemContent((ctx) => {
    if (kernel.getMemberRole(accountId) !== "owner") return;
    changed = changeWorkspaceExplainerCopy(ctx, entryId, change);
    if (changed && "remove" in change) ctx.scheduleAlarm(COPY_CLEANUP_ALARM, ctx.now);
  });
  return changed;
}

export async function readRetainedExplainerObject(
  kernel: WorkspaceStoreKernel,
  store: SqliteExecutor,
  bucket: R2Bucket | undefined,
  workspaceId: string,
  accountId: string,
  entryId: string,
  version: number,
  width?: ExplainerThumbnailWidth,
): Promise<{ html: string } | { png: string } | "unavailable" | null> {
  const authorized = () => {
    const [entry] = readWorkspaceExplainerEntries(store, entryId);
    return (
      entry?.copyState === "retained" &&
      entry.version === version &&
      kernel.getMemberRole(accountId)
    );
  };
  if (!authorized()) return null;
  const prefix = entryPrefix(workspaceId, entryId);
  try {
    const object = await bucket?.get(`${prefix}${width ? `${width}.png` : "body.html"}`);
    if (!object) return width ? null : "unavailable";
    const value = width
      ? { png: encodeThumbnail(await object.arrayBuffer()) }
      : { html: await object.text() };
    return authorized() ? value : null;
  } catch {
    return "unavailable";
  }
}

export function retainedExplainerBytes(store: SqliteExecutor): number {
  return z
    .object({ bytes: z.number().nonnegative() })
    .parse(
      store.get(
        "SELECT COALESCE(SUM(bytes), 0) AS bytes FROM wsx_explainer_copies WHERE removed = 0",
      ),
    ).bytes;
}

export function searchRetainedExplainers(
  store: SqliteExecutor,
  workspaceId: string,
  query: string,
): ExplainerSearchHit[] {
  const { hits } = searchExplainerIndex(query, (expression) =>
    store.all(
      `SELECT c.entry_id AS id, json_extract(e.payload, '$.title') AS title,
       json_extract(e.payload, '$.version') AS version,
       json_extract(e.payload, '$.updatedAt') AS updatedAt, c.body, c.desktop AS thumbnail
     FROM wsx_explainer_copy_index
     JOIN wsx_explainer_entries e ON e.entry_id = wsx_explainer_copy_index.id
     JOIN wsx_explainer_copies c ON c.entry_id = e.entry_id
     WHERE wsx_explainer_copy_index MATCH ? AND c.removed = 0
     ORDER BY bm25(wsx_explainer_copy_index, 0, 5, 1), updatedAt DESC, id
     LIMIT 30`,
      expression,
    ),
  );
  for (const hit of hits) hit.workspaceId = workspaceId;
  return hits;
}
