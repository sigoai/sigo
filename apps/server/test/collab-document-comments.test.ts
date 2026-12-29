import "fake-indexeddb/auto";
import {
  clearAllCollabStorage,
  openCollabDocument,
  nameCollabRevision,
  restoreCollabRevision,
} from "@sigo/collab/client";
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
  ) as unknown as { settles(): Promise<number>; forceCompaction(): Promise<boolean> };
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
  return {
    api: { ...options, roomId: client.roomId, fetch: createMiniflareFetch(service) },
    id,
    current,
    client,
    text,
    connect,
    fragment,
    anchor,
    sync,
    threadId,
    room,
    store,
    rows,
  };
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

it("rebinds exact ranges in a new generation even for repeated and truncated quotes", async () => {
  const { id, sync, client, room, rows, connect } = await openDocument();
  const settled = await room.settles();
  client.setMarkdown(
    [
      "one\n\ntwo",
      "- first\n  - nested",
      "| A | B |\n|---|---|\n| left | right |",
      "again again",
      "long" + "x".repeat(510) + "tail",
      "你好 世界",
      "---",
      "![caption](https://example.com/test.png)",
    ].join("\n\n"),
  );
  await expect.poll(() => room.settles()).toBeGreaterThan(settled);
  const binding = createDocumentCommentResolver(client.document, 1);
  const ranges: { from: number; to: number }[] = [];
  for (const [start, end] of [
    ["one", "two"],
    ["nested", "nested"],
    ["left", "right"],
    ["again", "again"],
    ["long", "tail"],
    ["你好", "世界"],
  ] as const) {
    let from = -1,
      to = -1;
    binding.doc.descendants((node, pos) => {
      if (node.text?.includes(start)) from = pos + node.text.lastIndexOf(start);
      if (node.text?.includes(end)) to = pos + node.text.lastIndexOf(end) + end.length;
    });
    expect(from).toBeGreaterThan(0);
    expect(to).toBeGreaterThan(from);
    ranges.push({ from, to });
  }
  binding.doc.forEach((node, from) => {
    if (node.isLeaf) ranges.push({ from, to: from + node.nodeSize });
  });
  expect(ranges).toHaveLength(8);
  const threads = [];
  for (const { from, to } of ranges) {
    const anchor = binding.capture(from, to)!;
    const threadId = crypto.randomUUID();
    await sync.mutate({
      mutationId: crypto.randomUUID(),
      type: "comments.post",
      payload: { id: threadId, subject: { kind: "document", id }, body: "Check", anchor },
    });
    await expect.poll(() => rows.get(threadId)?.anchor).toEqual(anchor);
    threads.push({ threadId, anchor, from, to });
  }
  expect(await room.forceCompaction()).toBe(true);
  const reader = await connect();
  expect(reader.getGeneration()).toBe(2);
  const after = createDocumentCommentResolver(reader.document, 2);
  for (const { threadId, anchor, from, to } of threads) {
    const current = () => rows.get(threadId)?.anchor;
    await expect
      .poll(current, { timeout: 5000 })
      .toMatchObject({ generation: 2, state: "anchored", quote: anchor.quote });
    expect(after.resolve(current()!)).toEqual({ state: "anchored", from, to });
  }
});

it("publishes the new generation when writeback fails and repairs positions on settle", async () => {
  const { room, store, anchor, current, connect } = await openDocument();
  await store.failNextAnchorWrite();
  expect(await room.forceCompaction()).toBe(true);
  expect(await store.anchorWrites()).toBe(1);
  expect(current()).toEqual(anchor);
  const reader = await connect();
  expect(reader.getGeneration()).toBe(2);
  const binding = createDocumentCommentResolver(reader.document, 2);
  expect(binding.resolve(current()!)).toEqual({ state: "anchored", from: 6, to: 10 });
  reader.appendParagraph("Repair");
  await expect.poll(current).toMatchObject({ generation: 2, quote: "cots", state: "anchored" });
  expect(current()?.start).not.toBe(anchor.start);
});

it("places delayed generation-one comments against the edited body and keeps lost quotes", async () => {
  const { id, client, sync, room, rows, connect } = await openDocument();
  client.setOnline(false);
  const binding = createDocumentCommentResolver(client.document, 1);
  const sent = [
    {
      threadId: crypto.randomUUID(),
      anchor: binding.capture(1, 5)!,
      state: "anchored",
      quote: "Best",
    },
    {
      threadId: crypto.randomUUID(),
      anchor: binding.capture(6, 10)!,
      state: "text_removed",
      quote: "cots",
    },
    {
      threadId: crypto.randomUUID(),
      anchor: binding.capture(18, 23)!,
      state: "detached",
      quote: "Other",
    },
  ] as const;
  expect(await room.forceCompaction()).toBe(true);
  const peer = await connect();
  const settled = await room.settles();
  expect(peer.deleteBlock(sent[2].anchor.blockId)).toBe(true);
  expect(peer.updateBlockText(sent[0].anchor.blockId, "The Best today")).toBe(true);
  await expect.poll(() => room.settles()).toBeGreaterThan(settled);

  // Deliver the outbox only after the last body settle. No writeback can help the reader yet.
  for (const { threadId, anchor, state, quote } of sent) {
    await sync.mutate({
      mutationId: crypto.randomUUID(),
      type: "comments.post",
      payload: {
        id: threadId,
        subject: { kind: "document", id },
        body: "Discuss " + quote,
        anchor,
      },
    });
    await expect.poll(() => rows.get(threadId)?.anchor).toEqual(anchor);
    const reader = createDocumentCommentResolver(peer.document, peer.getGeneration()!);
    const range = reader.resolve(rows.get(threadId)!.anchor);
    expect(range).toMatchObject({ state, ...(state === "anchored" && { from: 5, to: 9 }) });
  }
  peer.appendParagraph("Settle delayed comments");
  for (const { threadId, state, quote } of sent) {
    await expect
      .poll(() => rows.get(threadId)?.anchor)
      .toMatchObject({ state, quote, ...(state === "anchored" && { generation: 2 }) });
  }
});

it("retains untouched anchors and exchanges detached blocks on restore and Undo", async () => {
  const { api, client, current, sync, id, rows, anchor } = await openDocument();
  const original = await nameCollabRevision({ ...api, revisionId: null, name: "Original" });
  async function annotateSecondBlock(quote: string) {
    const captured = createDocumentCommentResolver(
      client.document,
      client.getGeneration()!,
    ).capture(18, 23)!;
    expect(captured.quote).toBe(quote);
    const threadId = crypto.randomUUID();
    await sync.mutate({
      mutationId: crypto.randomUUID(),
      type: "comments.post",
      payload: { id: threadId, subject: { kind: "document", id }, body: quote, anchor: captured },
    });
    const read = () => rows.get(threadId)?.anchor;
    await expect.poll(read).toEqual(captured);
    return { captured, read, threadId };
  }
  const earlier = await annotateSecondBlock("Other");
  await sync.mutate({
    mutationId: crypto.randomUUID(),
    type: "comments.setThreadResolution",
    payload: { threadId: earlier.threadId, resolution: { conclusionId: null } },
  });
  expect(client.deleteBlock(earlier.captured.blockId)).toBe(true);
  client.appendParagraph("Later words");
  await expect.poll(earlier.read).toMatchObject({ state: "detached" });
  const later = await annotateSecondBlock("Later");
  function checkUntouched() {
    expect(rows.list()).toHaveLength(3);
    expect(current()).toMatchObject({ blockId: anchor.blockId, state: "anchored" });
    expect(
      createDocumentCommentResolver(client.document, client.getGeneration()!).resolve(current()!),
    ).toEqual({ state: "anchored", from: 6, to: 10 });
  }
  const { undoRevisionId } = await restoreCollabRevision({ ...api, revisionId: original.id });
  await expect
    .poll(earlier.read)
    .toMatchObject({ state: "anchored", blockId: earlier.captured.blockId });
  await expect.poll(later.read).toMatchObject({ state: "detached", quote: "Later" });
  await expect.poll(() => client.getMarkdown()).toContain("Other words");
  checkUntouched();
  if (!undoRevisionId) throw new Error("Missing Undo revision");
  await restoreCollabRevision({ ...api, revisionId: undoRevisionId });
  await expect
    .poll(later.read)
    .toMatchObject({ state: "anchored", blockId: later.captured.blockId });
  await expect.poll(earlier.read).toMatchObject({ state: "detached", quote: "Other" });
  await expect.poll(() => client.getMarkdown()).toContain("Later words");
  checkUntouched();
});
