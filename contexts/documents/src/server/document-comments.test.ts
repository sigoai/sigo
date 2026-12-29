import { openNodeSqliteStore } from "@sigo/sqlite-store";
import { createTasksWorkspaceModule } from "@sigo/tasks/server";
import { createProjectsWorkspaceModule, WorkspaceStoreKernel } from "@sigo/workspaces/server";
import { it, expect } from "vitest";

import { createDocumentId } from "../contract.ts";
import { createWorkspaceDocumentsModule, documentComments } from "../server.ts";

it("opens an anchored thread for a Guest and refuses invalid starts and replies to trashed Documents", async () => {
  const store = openNodeSqliteStore(":memory:");
  try {
    const kernel = new WorkspaceStoreKernel({
      verifyOutgoing: true,
      store,
      modules: [
        createProjectsWorkspaceModule(),
        createTasksWorkspaceModule({ documentComments }),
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
      ],
    });
    const send = (type: string, payload: unknown, accountId = "ada") =>
      kernel.executeMutation({ type, payload, accountId, mutationId: crypto.randomUUID() });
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
    const post = { id: "a", subject, body: "Hello?", anchor };
    const parentId = createDocumentId();
    await send("documents.create", { id: parentId, title: "Parent" });
    await send("documents.create", { id: documentId, title: "Notes", parentId });
    await send("comments.post", post, "bob");
    await send("comments.post", { id: "b", threadId: "a", body: "Hi" });
    const snapshot = await kernel.pull({ accountId: "ada", sinceSeq: 0 });
    if (snapshot.mode !== "snapshot") throw new Error("Expected a snapshot.");
    const rows = (name: string) => snapshot.collections.find((c) => c.collection === name)?.items;
    expect(
      snapshot.collections.find((row) => row.collection === "document_comment_anchors")?.deferred,
    ).toBe(true);
    expect(rows("document_comment_anchors")).toEqual([{ id: "a", documentId, anchor }]);
    expect(rows("comments")).toMatchObject([
      { subject, body: "Hello?" },
      { subject, body: "Hi" },
    ]);
    for (const input of [
      { id: "c", subject, body: "Unanchored" },
      { ...post, id: "c", subject: { kind: "task", id: "t" } },
      { ...post, id: "c", anchor: { ...anchor, quote: "x".repeat(501) } },
    ]) {
      await expect(send("comments.post", input)).rejects.toMatchObject({
        code: "INVALID_MUTATION",
      });
    }
    await expect(
      send("comments.post", {
        ...post,
        id: "c",
        subject: { ...subject, id: createDocumentId(Date.now()) },
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    const updates = async () => {
      const result = await kernel.pull({ accountId: "bob", sinceSeq: 0 });
      if (result.mode !== "snapshot") throw new Error("Expected a snapshot.");
      return result.collections.find((c) => c.collection === "comment_updates")?.items;
    };
    const unread = await updates();
    expect(unread).toHaveLength(1);
    await send("documents.delete", { id: parentId });
    expect(await updates()).toEqual([]);
    for (const [type, payload] of [
      ["comments.post", { ...post, id: "c" }],
      ["comments.post", { id: "c", threadId: "a", body: "Late" }],
      ["comments.setReaction", { commentId: "a", emoji: "👍", reacted: true }],
      ["comments.setThreadResolution", { threadId: "a", resolution: { conclusionId: null } }],
    ] as const) {
      await expect(send(type, payload)).rejects.toMatchObject({
        code: "CONFLICT",
        message: expect.stringContaining("Document was deleted"),
        data: { reason: "document_deleted", documentId },
      });
    }
    await send("documents.restore", { id: parentId });
    expect(await updates()).toEqual(unread);
  } finally {
    store.close();
  }
});
