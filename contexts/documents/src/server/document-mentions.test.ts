import { openNodeSqliteStore } from "@sigo/sqlite-store";
import { LIST_TASK_EVENTS_QUERY, listTaskEventsResultSchema } from "@sigo/tasks/contract";
import { createTasksWorkspaceModule } from "@sigo/tasks/server";
import type { WaitingMention } from "@sigo/workspaces/contract";
import { createProjectsWorkspaceModule, WorkspaceStoreKernel } from "@sigo/workspaces/server";
import { it, expect, onTestFinished } from "vitest";

import { createDocumentId } from "../contract.ts";
import { createWorkspaceDocumentsModule, documentComments } from "../server.ts";

const guest = "[@Bob](sigo://member/bob)";
const owner = "[@Ada](sigo://member/ada)";

async function discussion() {
  const store = openNodeSqliteStore(":memory:");
  onTestFinished(() => store.close());
  const published = new Map<string, WaitingMention | null>();
  const alerts: unknown[] = [];
  let now = Date.now();
  const kernel = new WorkspaceStoreKernel({
    now: () => now,
    verifyOutgoing: true,
    store,
    modules: [
      createProjectsWorkspaceModule(),
      createTasksWorkspaceModule({
        documentComments,
        sendAlert: async (alert) => {
          alerts.push(alert);
        },
        publishMentions: async (_, summaries) => {
          for (const row of summaries) published.set(row.accountId, row.waiting?.items[0] ?? null);
        },
      }),
      createWorkspaceDocumentsModule(),
    ],
  });
  await kernel.applyRosterSnapshot({
    workspaceId: "ws",
    workspaceKey: "PAY",
    rosterVersion: 1,
    deletedAt: null,
    members: [
      { accountId: "ada", role: "owner", name: "Ada" },
      { accountId: "bob", role: "guest", name: "Bob" },
      { accountId: "mei", role: "member", name: "Mei" },
    ],
  });
  const send = (type: string, payload: unknown, accountId = "ada") => {
    now += 1;
    return kernel.executeMutation({ type, payload, accountId, mutationId: crypto.randomUUID() });
  };
  const documentId = createDocumentId(Date.now());
  const subject = { kind: "document", id: documentId };
  const anchor = {
    start: "AAEA",
    end: "AAEB",
    blockId: "p",
    generation: 1,
    quote: "Hello",
    state: "anchored",
  };
  await send("documents.create", { id: documentId, title: "Notes" });
  const post = (body: string) => send("comments.post", { id: "a", subject, body, anchor });
  async function updates(accountId: string) {
    const snapshot = await kernel.pull({ accountId, sinceSeq: 0 });
    if (snapshot.mode !== "snapshot") throw new Error("Expected a snapshot.");
    return snapshot.collections.find((c) => c.collection === "comment_updates")?.items;
  }
  const advance = async (ms: number) => {
    now += ms;
    await kernel.onAlarm();
  };
  return { kernel, published, subject, post, send, updates, advance, alerts };
}

it("alerts only on named comments, with the current title, and withdraws on a phone read", async () => {
  const { kernel, subject, post, send, advance, alerts } = await discussion();
  await post(guest);
  await advance(9999);
  expect(alerts).toEqual([]);
  await kernel.applyEntityBodySnapshot({
    entityId: subject.id,
    entityType: "document",
    bodyKind: "body",
    title: "New title",
    markdown: "Edited",
    plainText: "Edited",
    blockCount: 1,
    wordCount: 1,
    lastEditedBy: "ada",
    lastEditedAt: 200,
  });
  await advance(1);
  expect(alerts).toMatchObject([
    {
      accountId: "bob",
      documentId: subject.id,
      taskId: null,
      commentId: "a",
      state: "blocked",
      author: "Ada",
      title: "Ada in New title",
      text: "@Bob",
    },
  ]);
  await send("documents.move", { id: subject.id, parentId: null, sortKey: "a0" });
  await send("comments.edit", { id: "a", body: guest + " edited" });
  await advance(10000);
  expect(alerts).toHaveLength(1);
  const deviceId = crypto.randomUUID();
  await send(
    "comments.markUpdatesRead",
    { subjects: [subject], through: 1000, commentIds: ["a"], deviceId },
    "bob",
  );
  await advance(1);
  expect(alerts).toMatchObject([{}, { state: "handled", documentId: subject.id, deviceId }]);
});

it("reads only the requested Document thread and leaves earlier mentions in other threads unread", async () => {
  const { kernel, subject, post, send, updates } = await discussion();
  await post(guest);
  await send("comments.post", {
    subject,
    id: "other",
    body: "Terms",
    anchor: {
      start: "AAEA",
      end: "AAEB",
      blockId: "p",
      generation: 1,
      quote: "Payment",
      state: "detached",
    },
  });
  await send("comments.post", { id: "reply", threadId: "other", body: guest });
  const query = (accountId: string) =>
    kernel.query({
      type: "comments.getDocumentThread",
      accountId,
      payload: { documentId: subject.id, commentId: "reply" },
    });
  const result = await query("bob");
  expect(result).toMatchObject({
    document: { id: subject.id, title: "Notes" },
    anchor: { quote: "Payment", state: "detached" },
    commentThreads: [{ id: "other", comments: [{ id: "other" }, { id: "reply" }] }],
    unread: { comments: [{ id: "other" }, { id: "reply", through: expect.any(Number) }] },
  });
  expect(await query("ada")).toMatchObject({ unread: null });
  const through = 1000;
  await send(
    "comments.markUpdatesRead",
    { subjects: [subject], through, commentIds: ["other", "reply"] },
    "bob",
  );
  expect(await query("bob")).toMatchObject({ unread: null });
  expect(await updates("bob")).toMatchObject([{ news: { commentId: "a" } }]);
  await send(
    "comments.markUpdatesRead",
    { subjects: [subject], through, commentIds: ["a"] },
    "bob",
  );
  expect(await updates("bob")).toEqual([]);
  await send("documents.delete", { id: subject.id });
  expect(await query("bob")).toBeNull();
});

it("publishes a Guest's private Document mention for the Inbox until they answer", async () => {
  const { kernel, published, subject, post, send, updates } = await discussion();
  await post(`${guest} ${owner} Please check`);
  expect(await updates("bob")).toMatchObject([
    {
      subject,
      waiting: { reason: "mention", since: expect.any(Number) },
      news: { commentId: "a" },
    },
  ]);
  expect(await updates("ada")).toEqual([]);
  expect(await updates("mei")).toEqual([]);
  await kernel.onAlarm();
  expect(published.get("bob")).toMatchObject({
    subject: { ...subject, title: "Notes" },
    commentId: "a",
    excerpt: "@Bob @Ada Please check",
  });
  await kernel.applyEntityBodySnapshot({
    entityId: subject.id,
    entityType: "document",
    bodyKind: "body",
    title: "New title",
    markdown: "Body",
    plainText: "Body",
    blockCount: 1,
    wordCount: 1,
    lastEditedBy: "ada",
    lastEditedAt: 200,
  });
  await kernel.onAlarm();
  expect(published.get("bob")?.subject.title).toBe("New title");
  await send("comments.post", { id: "b", threadId: "a", body: "Done" }, "bob");
  await kernel.onAlarm();
  expect(published.get("bob")).toBeNull();
  expect(await updates("bob")).toEqual([]);
});

it("links the Task Activity back to the Document comment until the link is edited out", async () => {
  const { kernel, subject, post, send } = await discussion();
  const mentions = async () => {
    const result = await kernel.query({
      type: LIST_TASK_EVENTS_QUERY,
      accountId: "bob",
      payload: { taskId: "pay" },
    });
    return listTaskEventsResultSchema
      .parse(result)
      .events.filter((event) => event.kind === "mentioned_in_document");
  };
  await send("tasks.create", { id: "pay", title: "Checkout" });
  await post("See [PAY-1](sigo://task/pay)");
  expect(await mentions()).toMatchObject([
    {
      payload: {
        mentionedIn: { documentId: subject.id, title: "Notes", threadId: "a", commentId: "a" },
      },
    },
  ]);
  await send("comments.edit", { id: "a", body: "Removed" });
  expect(await mentions()).toEqual([]);
});

it("only newly named people wait after edits, and a coding agent can mention its own user", async () => {
  const { kernel, published, post, send, subject } = await discussion();
  await post(guest);
  await send("comments.markUpdatesRead", { subjects: [subject], through: 1000 }, "bob");
  await send("comments.edit", { id: "a", body: "Removed" });
  await send("comments.edit", { id: "a", body: `${guest} [@Mei](sigo://member/mei)` });
  await kernel.onAlarm();
  expect(published.get("bob")).toBeNull();
  expect(published.get("mei")).toMatchObject({ commentId: "a" });
  await send("comments.post", { id: "via", threadId: "a", body: owner, via: "Codex" });
  await kernel.onAlarm();
  expect(published.get("ada")).toMatchObject({ commentId: "via", via: "Codex" });
});

it("delivers one private update to the creator, commenters and mentioned followers and honors Guest opt-out", async () => {
  const { subject, send, updates } = await discussion();
  const reply = (id: string, body: string, actor: string) =>
    send("comments.post", { id, threadId: "root", body }, actor);
  await send(
    "comments.post",
    {
      id: "root",
      subject,
      body: guest,
      anchor: {
        start: "AAEA",
        end: "AAEB",
        blockId: "p",
        generation: 1,
        quote: "Hello",
        state: "anchored",
      },
    },
    "mei",
  );
  expect(await updates("ada")).toMatchObject([{ subject, firstCommentId: "root", waiting: null }]);
  expect(await updates("mei")).toEqual([]);
  await reply("next", "Details", "ada");
  expect(await updates("ada")).toEqual([]);
  expect(await updates("mei")).toMatchObject([{ subject, firstCommentId: "next" }]);
  expect(await updates("bob")).toMatchObject([{ subject, firstCommentId: "root" }]);
  await reply("answer", "Understood", "bob");
  expect(await updates("bob")).toEqual([]);
  await send("comments.setFollowing", { subject, following: false }, "bob");
  await reply("ordinary", "Notes", "mei");
  expect(await updates("bob")).toEqual([]);
  await reply("direct", guest, "ada");
  expect(await updates("bob")).toMatchObject([
    {
      subject,
      firstCommentId: "direct",
      waiting: { reason: "mention", since: expect.any(Number) },
    },
  ]);
  await reply("dismiss", "Received", "bob");
  await reply("later", "Notes", "mei");
  expect(await updates("bob")).toEqual([]);
  await send("comments.setFollowing", { subject, following: true }, "bob");
  await reply("last", "Notes", "mei");
  expect(await updates("bob")).toMatchObject([{ subject, firstCommentId: "last" }]);
});

it("follows existing Documents for their creators when discussions are installed", async () => {
  const store = openNodeSqliteStore(":memory:");
  onTestFinished(() => store.close());
  const modules = [createProjectsWorkspaceModule(), createWorkspaceDocumentsModule()];
  const before = new WorkspaceStoreKernel({ store, modules });
  await before.applyRosterSnapshot({
    workspaceId: "ws",
    workspaceKey: "PAY",
    rosterVersion: 1,
    deletedAt: null,
    members: [{ accountId: "ada", role: "owner", name: "Ada" }],
  });
  const id = createDocumentId(Date.now());
  await before.executeMutation({
    accountId: "ada",
    mutationId: crypto.randomUUID(),
    type: "documents.create",
    payload: { id, title: "Before" },
  });
  const after = new WorkspaceStoreKernel({
    store,
    modules: [...modules, createTasksWorkspaceModule({ documentComments })],
  });
  const result = await after.pull({ accountId: "ada", sinceSeq: 0 });
  if (result.mode !== "snapshot") throw new Error("Expected a snapshot.");
  expect(result.collections.find((c) => c.collection === "comment_followers")?.items).toMatchObject(
    [{ subject: { kind: "document", id }, accountId: "ada" }],
  );
});

it("does not notify followers when somebody moves, edits or renames a Document", async () => {
  const { kernel, send, subject, updates } = await discussion();
  const parentId = createDocumentId(Date.now());
  await send("documents.create", { id: parentId, title: "Folder" });
  await send("documents.move", { id: subject.id, parentId, sortKey: "a0" }, "mei");
  await kernel.applyEntityBodySnapshot({
    entityId: subject.id,
    entityType: "document",
    bodyKind: "body",
    title: "Changed",
    markdown: "Edited",
    plainText: "Edited",
    blockCount: 1,
    wordCount: 1,
    lastEditedBy: "mei",
    lastEditedAt: Date.now(),
  });
  expect(await updates("ada")).toEqual([]);
});
