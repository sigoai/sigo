import type { SqliteStore } from "@sigo/sqlite-store";
import type { SyncStore } from "@sigo/sync-store";
import { z } from "zod";

import { settlePublicRequest } from "./agent-access-store.ts";
import {
  EXPLAINER_COLLECTION,
  explainerThumbnailWidths,
  type ExplainerPublishReceipt,
  type ExplainerSummary,
} from "./contract.ts";
import type { ValidatedPublication, ExplainerResult } from "./server.ts";
import { refreshExplainerShare } from "./share-store.ts";
import { prepareExplainerPreview, thumbnailKey, type ExplainerRenderer } from "./store-preview.ts";
import { readExplainerBytes, stagedRowSchema } from "./store-schema.ts";
import { replaceExplainerSearch } from "./store-search.ts";

export interface ExplainerContent {
  put(key: string, html: ArrayBuffer): Promise<void>;
  get(key: string): Promise<string | undefined>;
  getThumbnail?(key: string): Promise<ArrayBuffer | undefined>;
  delete(keys: string[]): Promise<void>;
  purgePrefix(prefix: string): Promise<void>;
}

export const STAGED_CONTENT_ALARM = "staged-content";
const HOUR = 60 * 60 * 1000;

async function digestBase64(input: ArrayBuffer | Uint8Array<ArrayBuffer>): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", input));
  return btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""));
}

async function publicationDigest(input: ValidatedPublication): Promise<string> {
  const html = await digestBase64(input.html);
  return digestBase64(
    new Uint8Array(
      new TextEncoder().encode(
        JSON.stringify([
          input.id ?? null,
          input.title,
          input.sourceNote,
          html,
          ...(input.reason ? [input.reason] : []),
          ...(input.origin || input.fileKey
            ? [{ origin: input.origin, fileKey: input.fileKey }]
            : []),
        ]),
      ),
    ),
  );
}

function publicationFileKey({
  fileKey,
  origin,
  retainComputerOrigin,
}: ValidatedPublication): string | undefined {
  const conversation = origin?.conversation;
  if (!retainComputerOrigin || !fileKey || !origin?.environmentId || !conversation)
    return undefined;
  return JSON.stringify([origin.environmentId, conversation.agent, conversation.id, fileKey]);
}

function existingPublication(
  sqlite: SqliteStore,
  fileKey: string | undefined,
  getSummary: (id: string) => ExplainerSummary | undefined,
): ExplainerSummary | undefined {
  if (!fileKey) return undefined;
  const row = sqlite.get("SELECT id FROM explainer_publication_files WHERE key = ?", fileKey);
  if (!row) return undefined;
  const previous = getSummary(publicationIdSchema.parse(row).id);
  return previous?.deletedAt == null ? previous : undefined;
}

const publicationIdSchema = z.object({ id: z.uuid() });

const receiptSchema = z.object({
  id: z.uuid(),
  version: z.number().int(),
  digest: z.string(),
  thumbnail: z.number(),
  overflow: z.number(),
});

function publishReceipt(
  id: string,
  version: number,
  hasThumbnail: boolean,
  overflow: boolean,
): ExplainerPublishReceipt {
  return {
    id,
    version,
    thumbnail: Number(hasThumbnail),
    ...(overflow && { warning: "PHONE_HORIZONTAL_OVERFLOW" }),
  };
}

export async function commitExplainerPublication({
  accountId,
  input,
  content,
  sqlite,
  sync,
  getSummary,
  render,
  beforeCommit,
  publicationBudget,
}: {
  accountId: string;
  input: ValidatedPublication;
  content: ExplainerContent;
  sqlite: SqliteStore;
  sync: SyncStore;
  getSummary: (id: string) => ExplainerSummary | undefined;
  render: ExplainerRenderer | undefined;
  beforeCommit: (id: string) => Promise<void>;
  publicationBudget: ((accountId: string) => Promise<number>) | undefined;
}): Promise<ExplainerResult<ExplainerPublishReceipt>> {
  if (input.id && getSummary(input.id)?.deletedAt != null) return { ok: false, code: "NOT_FOUND" };
  const digest = input.publishId ? await publicationDigest(input) : undefined;
  if (input.publishId) {
    const stored = sqlite.get(
      `SELECT v.id, v.version, v.publish_digest AS digest, COALESCE(p.desktop, 0) AS thumbnail,
              COALESCE(p.overflow, 0) AS overflow
       FROM explainer_versions v LEFT JOIN explainersearch_versions p USING (id, version)
       WHERE v.publish_id = ?`,
      input.publishId,
    );
    if (stored) {
      const receipt = receiptSchema.parse(stored);
      if (getSummary(receipt.id)?.deletedAt != null) return { ok: false, code: "NOT_FOUND" };
      return receipt.digest === digest
        ? {
            ok: true,
            value: publishReceipt(
              receipt.id,
              receipt.version,
              Boolean(receipt.thumbnail),
              Boolean(receipt.overflow),
            ),
          }
        : { ok: false, code: "PUBLISH_ID_CONFLICT" };
    }
  }
  const fileKey = publicationFileKey(input);
  const origin = input.retainComputerOrigin
    ? input.origin
    : input.origin?.repository && { repository: input.origin.repository };
  const publicationTerminal =
    fileKey && origin?.environmentId && origin.terminal
      ? { environmentId: origin.environmentId, ...origin.terminal }
      : undefined;
  const previous = input.id
    ? getSummary(input.id)
    : existingPublication(sqlite, fileKey, getSummary);
  if (input.id && (!previous || previous.deletedAt != null))
    return { ok: false, code: "NOT_FOUND" };
  if (publicationBudget) {
    let budget: number;
    try {
      budget = await publicationBudget(accountId);
    } catch {
      return { ok: false, code: "STORAGE_UNAVAILABLE" };
    }
    if (readExplainerBytes(sqlite) + input.html.byteLength > budget) {
      return { ok: false, code: "STORAGE_LIMIT_REACHED" };
    }
  }
  const id = previous?.id ?? crypto.randomUUID();
  const version = (previous?.version ?? 0) + 1;
  const now = Date.now();
  const key = `${accountId}/${id}/${crypto.randomUUID()}.html`;
  const preview = await prepareExplainerPreview(input.html, render);
  const thumbnails = explainerThumbnailWidths.flatMap((width) => {
    const png = preview[width];
    return png?.byteLength && png.byteLength <= 512 * 1024
      ? [{ width, key: thumbnailKey(key, width), png }]
      : [];
  });
  // Reserve the immutable object key and schedule cleanup before sending anything to R2.
  await sync.write(now, (context) => {
    const { tx } = context;
    for (const staged of [key, ...thumbnails.map((item) => item.key)]) {
      tx.run("INSERT INTO explainer_staged_content VALUES (?)", staged);
    }
    if (!sync.hasAlarm(STAGED_CONTENT_ALARM, tx))
      context.scheduleAlarm(STAGED_CONTENT_ALARM, now + HOUR);
  });
  try {
    await content.put(key, input.html);
  } catch {
    return { ok: false, code: "STORAGE_UNAVAILABLE" };
  }

  const storedThumbnails: typeof thumbnails = [];
  for (const thumbnail of thumbnails) {
    try {
      await content.put(thumbnail.key, thumbnail.png);
      storedThumbnails.push(thumbnail);
    } catch {
      // A failed thumbnail write leaves the staged key for cleanup and the title card for readers.
    }
  }

  const hasDesktop = storedThumbnails.some(({ width }) => width === "desktop");

  // Order publication against the Workspace departure generation after the external content writes.
  // The Account queue keeps departure reconciliation and other publications behind this commit.
  if (previous) await beforeCommit(id);
  await sync.write(now, (context) => {
    const { tx } = context;
    const createdAt = previous?.createdAt ?? now;
    tx.run(
      `INSERT INTO explainer_summaries (id, title, version, created_at, updated_at, publication_terminal) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET title = excluded.title, version = excluded.version, updated_at = excluded.updated_at, publication_terminal = excluded.publication_terminal`,
      id,
      input.title,
      version,
      createdAt,
      now,
      publicationTerminal ? JSON.stringify(publicationTerminal) : null,
    );
    tx.run(
      `INSERT INTO explainer_versions (id, version, title, source_note, bytes, published_at, object_key, publish_id, publish_digest, reason, origin)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      version,
      input.title,
      input.sourceNote,
      input.html.byteLength,
      now,
      key,
      input.publishId ?? null,
      digest ?? null,
      input.reason ?? null,
      origin ? JSON.stringify(origin) : null,
    );
    if (fileKey) {
      tx.run(
        `INSERT INTO explainer_publication_files VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET id = excluded.id`,
        fileKey,
        id,
      );
    }
    tx.run(
      "INSERT INTO explainersearch_versions VALUES (?, ?, ?, ?, ?)",
      id,
      version,
      Number(hasDesktop),
      Number(storedThumbnails.some(({ width }) => width === "phone")),
      Number(preview.overflow),
    );
    replaceExplainerSearch(tx, id, input.title, preview.text);
    for (const committed of [key, ...storedThumbnails.map((item) => item.key)]) {
      tx.run("DELETE FROM explainer_staged_content WHERE object_key = ?", committed);
    }
    const summary = {
      id,
      title: input.title,
      version,
      createdAt,
      updatedAt: now,
      lastUsedAt: previous?.lastUsedAt ?? createdAt,
      thumbnail: Number(hasDesktop),
      publicationTerminal,
    };
    if (previous) settlePublicRequest(context, id);
    refreshExplainerShare(context, summary);
    context.emitChange({
      collection: EXPLAINER_COLLECTION,
      op: "upsert",
      entityId: id,
      payload: summary,
    });
  });
  return { ok: true, value: publishReceipt(id, version, hasDesktop, preview.overflow) };
}

export async function cleanStagedContent(
  sqlite: SqliteStore,
  content: ExplainerContent,
): Promise<void> {
  const keys = sqlite
    .all("SELECT object_key AS key FROM explainer_staged_content")
    .map((row) => stagedRowSchema.parse(row).key);
  for (let start = 0; start < keys.length; start += 1000) {
    await content.delete(keys.slice(start, start + 1000));
  }
  sqlite.run("DELETE FROM explainer_staged_content");
}
