import "fake-indexeddb/auto";
import { clearAllCollabStorage, openCollabDocument } from "@sigo/collab/client";
import {
  COLLAB_XML_FRAGMENT_NAME,
  formatCollabRoomObjectName,
  createDocumentCommentResolver,
  formatDocumentBodyRoomId,
} from "@sigo/collab/schema";
import { DOCUMENT_SYNC_COLLECTIONS, documentAnchorsDescriptor } from "@sigo/documents/client";
import { CREATE_DOCUMENT_MUTATION, createDocumentId } from "@sigo/documents/contract";
import { TASK_SYNC_COLLECTIONS } from "@sigo/tasks/client";
import { openWorkspaceSyncSession } from "@sigo/workspaces/client";
import { expect, it, onTestFinished } from "vitest";

import { createTestAccount } from "./accounts.ts";
import {
  createMiniflareCollabConnector,
  createMiniflareFetch,
  createMiniflareSyncConnector,
  createWorkspaceViaApi,
} from "./collab-room-helpers.ts";
import { startService } from "./service.ts";

async function openDocument() {
  const service = await startService({
    collabHost: true,
    bindings: { TEST_DOCUMENT_COMMENTS: "1" },
  });
  onTestFinished(async () => {
    await service.dispose();
    await clearAllCollabStorage();
  });
  const owner = await createTestAccount(await service.d1(), {
    name: "Leen",
    email: "leen-doc@example.com",
  });
  const workspace = await createWorkspaceViaApi(service, owner.sessionToken, {
    name: "Payments",
    key: "PAY",
  });
  const options = {
    workspaceId: workspace.id,
    serviceOrigin: service.origin.origin,
    getToken: () => owner.sessionToken,
  };
  const sync = openWorkspaceSyncSession({
    ...options,
    collections: [...DOCUMENT_SYNC_COLLECTIONS, ...TASK_SYNC_COLLECTIONS],
    connectWebSocket: createMiniflareSyncConnector(service),
    fetch: createMiniflareFetch(service),
  });
  onTestFinished(() => sync.close());
  await sync.ready;
  const id = createDocumentId();
  await sync.mutate({
    mutationId: crypto.randomUUID(),
    type: CREATE_DOCUMENT_MUTATION,
    payload: { id, title: "Q4 launch" },
  });
  const partition = sync.getPartition(id);
  partition.open();
  const rows = partition.getCollection(documentAnchorsDescriptor);
  const connect = async () => {
    const client = openCollabDocument({
      ...options,
      roomId: formatDocumentBodyRoomId(id),
      persistence: false,
      connectWebSocket: createMiniflareCollabConnector(service),
    });
    onTestFinished(() => client.destroy());
    await client.synced;
    return client;
  };
  const client = await connect();
  client.setMarkdown("Best cots today\n\nOther words");
  const stores = await service.miniflare.getDurableObjectNamespace(
    "WORKSPACE_STORE",
    "sigo-server",
  );
  const store = stores.get(stores.idFromName(workspace.id)) as unknown as {
    failNextAnchorWrite(): Promise<void>;
    anchorWrites(): Promise<number>;
  };
  const rooms = await service.miniflare.getDurableObjectNamespace("COLLAB_ROOM", "sigo-server");
  const room = rooms.get(
    rooms.idFromName(formatCollabRoomObjectName(workspace.id, client.roomId)),
  ) as unknown as { settles(): Promise<number> };
  await expect.poll(() => room.settles()).toBeGreaterThan(0);
  expect(await store.anchorWrites()).toBe(0);
  const anchor = createDocumentCommentResolver(client.document, client.getGeneration()!).capture(
    6,
    10,
  )!;
  expect(anchor.quote).toBe("cots");
  const threadId = crypto.randomUUID();
  await sync.mutate({
    mutationId: crypto.randomUUID(),
    type: "comments.post",
    payload: { id: threadId, subject: { kind: "document", id }, body: "Spelling?", anchor },
  });
  const current = () => rows.get(threadId)?.anchor;
  await expect.poll(current).toEqual(anchor);
  const fragment = client.document.getXmlFragment(COLLAB_XML_FRAGMENT_NAME);
  const first = fragment.get(0);
  if (!("get" in first)) throw new Error("Missing paragraph");
  const text = first.get(0);
  if (!("toDelta" in text)) throw new Error("Missing paragraph text");
  return { current, client, text, connect, fragment, anchor, sync, threadId, room, store, rows };
}

it("settles the corrected quote for a reader opening the Document later", async () => {
  const { client, current, text, connect } = await openDocument();
  client.document.transact(() => {
    text.delete(6, 1);
    text.insert(6, "a");
    text.insert(0, "The ");
    text.insert(text.length, "!");
  });
  await expect.poll(current).toMatchObject({ quote: "cats", state: "anchored" });
  const reader = await connect();
  expect(
    createDocumentCommentResolver(reader.document, reader.getGeneration()!).resolve(current()!),
  ).toEqual({ state: "anchored", from: 10, to: 14 });
});

it("settles the body even when the anchor write fails, then repairs the row on the next settle", async () => {
  const { current, client, room, store, text, anchor, rows } = await openDocument();
  let writes = 0;
  onTestFinished(
    rows.subscribe(() => {
      writes++;
    }),
  );
  let settled = await room.settles();
  client.appendParagraph("More");
  await expect.poll(() => room.settles()).toBeGreaterThan(settled);
  expect(await store.anchorWrites()).toBe(0);
  expect(writes).toBe(0);

  settled = await room.settles();
  await store.failNextAnchorWrite();
  text.insert(6, "o");
  await expect.poll(() => store.anchorWrites()).toBe(1);
  await expect.poll(() => room.settles()).toBeGreaterThan(settled);
  expect(current()).toEqual(anchor);
  expect(
    createDocumentCommentResolver(client.document, client.getGeneration()!).resolve(anchor),
  ).toEqual({ state: "anchored", from: 6, to: 11 });
  client.appendParagraph("Retry");
  await expect.poll(current).toMatchObject({ quote: "coots" });
  expect(writes).toBe(1);
});

it("re-encodes a moved block while resolved and reattaches after deleting words and the block", async () => {
  const { client, current, fragment, sync, threadId, anchor, connect } = await openDocument();
  const resolution = (resolved: boolean) =>
    sync.mutate({
      mutationId: crypto.randomUUID(),
      type: "comments.setThreadResolution",
      payload: { threadId, resolution: resolved ? { conclusionId: null } : null },
    });
  await resolution(true);
  const first = fragment.get(0);
  if (!("get" in first)) throw new Error("Missing paragraph");
  const moved = first.clone();
  client.document.transact(() => {
    fragment.delete(0);
    fragment.push([moved]);
  });
  await expect.poll(() => current()?.start).not.toBe(anchor.start);
  expect(current()).toMatchObject({ blockId: anchor.blockId, state: "anchored", quote: "cots" });
  await resolution(false);
  const locate = () =>
    createDocumentCommentResolver(client.document, client.getGeneration()!).resolve(current()!);
  expect(locate()).toEqual({ state: "anchored", from: 19, to: 23 });
  const editor = await connect();
  expect(editor.updateBlockText(anchor.blockId, "Best today")).toBe(true);
  await expect.poll(current).toMatchObject({ state: "text_removed", quote: "cots" });
  expect(locate()).toMatchObject({ state: "text_removed", from: 13 });
  expect(editor.undo()).toBe(true);
  await expect.poll(current).toMatchObject({ state: "anchored", quote: "cots" });
  expect(editor.deleteBlock(anchor.blockId)).toBe(true);
  await expect.poll(current).toMatchObject({ state: "detached", quote: "cots" });
  await resolution(true);
  expect(current()?.state).toBe("detached");
  await resolution(false);
  expect(editor.undo()).toBe(true);
  const restored = editor.document.getXmlFragment(COLLAB_XML_FRAGMENT_NAME).get(1);
  if (!("get" in restored)) throw new Error("Missing restored paragraph");
  const words = restored.get(0);
  if (!("toDelta" in words)) throw new Error("Missing restored text");
  words.insert(6, "o");
  await expect
    .poll(current, { timeout: 5000 })
    .toMatchObject({ state: "anchored", quote: "coots" });
  expect(locate()).toEqual({ state: "anchored", from: 19, to: 24 });
});
