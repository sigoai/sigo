import { fromBase64, toBase64 } from "lib0/buffer";
import * as Y from "yjs";

import { replayGenerationDiff } from "./client-generation-replay.ts";
import { postSyncRequest, type SyncOfflineCollabDocumentOptions } from "./client-offline-sync.ts";
import { collabBinding, createIndexedDbCollabPersistence } from "./client-persistence.ts";
import { collabStateDigest } from "./offline-sync-digest.ts";
import { collabRoomSyncPath, yjsStateToMarkdown } from "./schema.ts";
import { yDocReadTitle } from "./title-fragment.ts";

function content(state: Uint8Array) {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, state);
    return { title: yDocReadTitle(doc), markdown: yjsStateToMarkdown(state) };
  } finally {
    doc.destroy();
  }
}

/** Read the live room under current membership before exposing any prior local content. */
export interface CollabDraftReview {
  readonly changes: ReturnType<typeof replayGenerationDiff>;
  readonly local: { title: string; markdown: string };
  readonly proposed: { title: string; markdown: string };
  readonly current: { title: string; markdown: string };
  reapply(): Promise<void>;
}
export async function reviewCollabDraft(
  options: SyncOfflineCollabDocumentOptions,
  sourceGeneration: number,
): Promise<CollabDraftReview | null> {
  const { workspaceId, roomId, serviceOrigin } = options;
  const binding = collabBinding(workspaceId, serviceOrigin);
  if (
    !binding ||
    !Number.isSafeInteger(sourceGeneration) ||
    sourceGeneration < 1 ||
    sourceGeneration >= binding.scope.recoveryGeneration
  )
    return null;
  const { accountId, recoveryGeneration } = binding.scope;
  const signal = AbortSignal.any([
    binding.controller.signal,
    ...(options.signal ? [options.signal] : []),
  ]);
  const request = async (body: Parameters<typeof postSyncRequest>[3]) => {
    signal.throwIfAborted();
    const token = await options.getToken();
    if (!token) throw new Error("Sign in again to review changes.");
    return postSyncRequest(
      recoveryGeneration,
      serviceOrigin + collabRoomSyncPath(workspaceId, roomId),
      token,
      { accountId, ...body },
      options.fetchImpl ?? fetch,
      signal,
    );
  };
  const response = await request({});
  if (response.kind !== "delta") return null;
  const prior = createIndexedDbCollabPersistence(undefined, {
    ...binding.scope,
    recoveryGeneration: sourceGeneration,
  });
  const record = await prior.loadRecord?.(workspaceId, roomId);
  if (!record) return null;
  const live = fromBase64(response.update);
  const targetDoc = new Y.Doc();
  try {
    Y.applyUpdate(targetDoc, live);
    const vector = Y.encodeStateVector(targetDoc);
    const changes = replayGenerationDiff({
      baseState: record.syncedBase ?? null,
      localState: record.state,
      targetDoc,
    });
    if (!changes.applied) return null;
    const update = toBase64(Y.encodeStateAsUpdate(targetDoc, vector));
    const expectedDigest = await collabStateDigest(live);
    const draftDigest = await collabStateDigest(record.state);
    signal.throwIfAborted();
    const proposed = Y.encodeStateAsUpdate(targetDoc);
    let pending: Promise<void> | undefined;
    const apply = async () => {
      const result = await request({
        generation: response.generation,
        update,
        reapply: { expectedDigest, draftDigest, requestId: crypto.randomUUID() },
      });
      if (result.kind === "stale_generation" || !result.pushed)
        throw new Error("The room changed. Review your draft again.");
    };
    return {
      changes,
      get local() {
        signal.throwIfAborted();
        return content(record.state);
      },
      get current() {
        signal.throwIfAborted();
        return content(live);
      },
      get proposed() {
        signal.throwIfAborted();
        return content(proposed);
      },
      async reapply() {
        signal.throwIfAborted();
        await (pending ??= apply());
      },
    };
  } finally {
    targetDoc.destroy();
  }
}
