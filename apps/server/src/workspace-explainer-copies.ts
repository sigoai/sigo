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
import { protectWorkspaceFile, putImmutableFile, type FileArchive } from "./workspace-files.ts";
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
  archive?: FileArchive,
): Pick<WorkspaceContentModule, "onAlarm" | "hooks"> {
  if (!bucket) return {};
  return {
    onAlarm: async (ctx) => {
      const entries = z
        .array(z.object({ id: z.uuid(), legacy: z.int().positive().nullable() }))
        .parse(
          ctx.store.all(
            "SELECT entry_id AS id,legacy_version AS legacy FROM wsx_explainer_copies WHERE removed = 1 LIMIT 32",
          ),
        );
      if (!entries.length) return;
      await ctx.scheduleAlarm(COPY_CLEANUP_ALARM, ctx.now + retryDelay);
      if (!archive) throw new Error("Workspace file protection unverified");
      for (const { id, legacy } of entries) {
        const prefix = entryPrefix(ctx.workspaceId, id);
        const page = await bucket.list({ prefix });
        if (page.truncated) throw new Error("Unexpected Workspace copy size");
        for (const { key } of page.objects) {
          await protectWorkspaceFile(bucket, key, archive, legacy ?? undefined);
          await bucket.delete(key);
        }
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
  archive?: FileArchive,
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
  const prefix = entryPrefix(workspaceId, entryId) + `v${version}/`;
  const source = await bucket.get(objectKey);
  if (!source) throw new Error("Could not read the selected Explainer version");
  const html = await source.text();
  const body = extractExplainerText(html);
  const [storedHtml, desktop, phone] = await Promise.allSettled([
    putImmutableFile(
      bucket,
      `${prefix}body.html`,
      new TextEncoder().encode(html).slice().buffer,
      archive,
    ),
    copyThumbnail(bucket, desktopKey, `${prefix}desktop.png`, archive),
    copyThumbnail(bucket, phoneKey, `${prefix}phone.png`, archive),
  ]);
  if (
    storedHtml.status === "rejected" ||
    !storedHtml.value ||
    desktop.status === "rejected" ||
    phone.status === "rejected"
  )
    throw new Error("Could not store the Explainer copy");
  const bytes = storedHtml.value + desktop.value + phone.value;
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
  archive: FileArchive | undefined,
): Promise<number> {
  if (!source) return 0;
  const thumbnail = await bucket.get(source);
  if (!thumbnail) throw new Error("Could not read the selected Explainer preview");
  return putImmutableFile(bucket, destination, await thumbnail.arrayBuffer(), archive);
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
  const pinned = store.get(
    "SELECT legacy_version AS legacy FROM wsx_explainer_copies WHERE entry_id=? AND removed=0",
    entryId,
  );
  if (!pinned) return null;
  const { legacy } = z.object({ legacy: z.int().positive().nullable() }).parse(pinned);
  if (legacy !== null && legacy !== version) return null;
  const prefix = entryPrefix(workspaceId, entryId) + (legacy === null ? `v${version}/` : "");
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
