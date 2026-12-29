import {
  COLLAB_ATTACHMENT_SWEEP_INTERVAL_MS,
  workspaceAttachmentPath,
  workspaceAttachmentR2Key,
} from "@sigo/collab/schema";
import { COLLAB_REVISIONS_MIGRATIONS } from "@sigo/collab/server";
import { createDocumentId } from "@sigo/documents/contract";
import { createWorkspaceDocumentsModule, documentComments } from "@sigo/documents/server";
import { openNodeSqliteStore, runNamespaceMigrations } from "@sigo/sqlite-store";
import { createTasksWorkspaceModule, TASKS_DO_MIGRATIONS } from "@sigo/tasks/server";
import { createProjectsWorkspaceModule, WorkspaceStoreKernel } from "@sigo/workspaces/server";
import { expect, it, onTestFinished } from "vitest";

import {
  COLLAB_ATTACHMENT_SWEEP_ALARM_OWNER,
  createCollabAttachmentRefStore,
  createCollabRoomsWorkspaceModule,
} from "../src/collab-rooms-module.ts";

// What a comment refers to outlives the weekly sweep (ADR-0112), with the modules the Service runs and its real alarms.

const DAY = 24 * 60 * 60 * 1000;
const WORKSPACE = "ws-payments";

async function openStore(store = openNodeSqliteStore(":memory:")) {
  onTestFinished(() => store.close());
  let now = 1_765_700_000_000;
  const files = new Set<string>();
  const bucket = {
    delete: (key: string) => Promise.resolve(void files.delete(key)),
  } as unknown as R2Bucket;
  const kernel = new WorkspaceStoreKernel({
    verifyOutgoing: true,
    store,
    now: () => now,
    modules: [
      createProjectsWorkspaceModule(),
      createTasksWorkspaceModule({ documentComments }),
      createWorkspaceDocumentsModule(),
      createCollabRoomsWorkspaceModule({
        collabRooms: {} as DurableObjectNamespace<never>,
        cloudStorage: bucket,
      }),
    ],
  });
  await kernel.applyRosterSnapshot({
    workspaceId: WORKSPACE,
    workspaceKey: "PAY",
    rosterVersion: 1,
    deletedAt: null,
    members: [
      { accountId: "ada", role: "owner", name: "Ada" },
      { accountId: "gus", role: "guest", name: "Gus" },
    ],
  });
  const send = (type: string, payload: object, accountId = "gus") =>
    kernel.executeMutation({
      accountId,
      mutationId: crypto.randomUUID(),
      type,
      payload,
    });
  const refs = createCollabAttachmentRefStore(store, bucket);
  return {
    store,
    kernel,
    send,
    /** Uploads a file and returns the Markdown that refers to it. */
    upload: async (attachmentId: string) => {
      const r2Key = workspaceAttachmentR2Key(WORKSPACE, attachmentId);
      files.add(r2Key);
      refs.registerUpload({ attachmentId, r2Key, uploadedAt: now });
      await kernel.ensureAlarmScheduled(
        COLLAB_ATTACHMENT_SWEEP_ALARM_OWNER,
        now + COLLAB_ATTACHMENT_SWEEP_INTERVAL_MS,
      );
      return `[trace.zip](${workspaceAttachmentPath(WORKSPACE, attachmentId)} "2.4 MB")`;
    },
    has: (attachmentId: string) => files.has(workspaceAttachmentR2Key(WORKSPACE, attachmentId)),
    /** Days pass, and every alarm that is due by then rings. */
    pass: async (days: number) => {
      for (let day = 0; day < days; day += 1) {
        now += DAY;
        await kernel.onAlarm();
      }
    },
  };
}

const subjects = ["task", "document"] as const;

async function createSubject(
  s: Awaited<ReturnType<typeof openStore>>,
  kind: (typeof subjects)[number],
) {
  const id = kind === "task" ? "task" : createDocumentId();
  await s.send(`${kind}s.create`, { id, title: "Pay" }, "ada");
  const subject = { kind, id };
  const anchor = {
    start: "AAEA",
    end: "AAEB",
    blockId: "p",
    generation: 1,
    quote: "Hello",
    state: "anchored",
  };
  return { subject, ...(kind === "document" && { anchor }) };
}

it.each(subjects)("keeps referenced files through the weekly sweep on a %s", async (kind) => {
  const s = await openStore();
  const start = await createSubject(s, kind);
  const said = await s.upload("file-in-comment");
  const answered = await s.upload("file-in-reply");
  await s.upload("file-in-nothing");
  await s.send("comments.post", {
    id: "why",
    ...start,
    body: `Look:\n\n${said}`,
  });
  await s.send("comments.post", { id: "because", threadId: "why", body: answered });

  await s.pass(100);
  expect(s.has("file-in-comment")).toBe(true);
  expect(s.has("file-in-reply")).toBe(true);
  expect(s.has("file-in-nothing")).toBe(false);
});

it("lets go of a file when it is edited out, and takes one that is edited in", async () => {
  const s = await openStore();
  await s.send("tasks.create", { id: "task", title: "Pay" }, "ada");
  const before = await s.upload("file-before");
  await s.send("comments.post", { id: "why", subject: { kind: "task", id: "task" }, body: before });
  await s.pass(60);
  const after = await s.upload("file-after");
  await s.send("comments.edit", { id: "why", body: after });

  await s.pass(20);
  expect(s.has("file-before")).toBe(true);
  await s.pass(30);
  expect(s.has("file-before")).toBe(false);
  expect(s.has("file-after")).toBe(true);
});

it("keeps the file of a deleted comment for as long as it can be restored, and for good once it is", async () => {
  const s = await openStore();
  await s.send("tasks.create", { id: "task", title: "Pay" }, "ada");
  for (const name of ["restored", "gone"]) {
    const body = await s.upload(`file-${name}`);
    await s.send("comments.post", { id: name, subject: { kind: "task", id: "task" }, body });
  }
  await s.pass(50);
  await s.send("comments.delete", { id: "restored" });
  await s.send("comments.delete", { id: "gone" });
  await s.pass(29);
  expect(s.has("file-restored")).toBe(true);
  await s.send("comments.restore", { id: "restored" });

  await s.pass(60);
  expect(s.has("file-restored")).toBe(true);
  expect(s.has("file-gone")).toBe(false);
});

it("lets go of the files of a Task that is purged, and not of one in the trash", async () => {
  const s = await openStore();
  await s.send("tasks.create", { id: "task", title: "Pay" }, "ada");
  const body = await s.upload("file-in-task");
  await s.send("comments.post", { id: "why", subject: { kind: "task", id: "task" }, body });
  await s.pass(40);
  await s.send("tasks.delete", { id: "task" }, "ada");
  await s.pass(29);
  expect(s.has("file-in-task")).toBe(true);
  await s.pass(50);
  expect(s.has("file-in-task")).toBe(false);
});

it("does not count a file of another Workspace", async () => {
  const s = await openStore();
  await s.send("tasks.create", { id: "task", title: "Pay" }, "ada");
  await s.upload("file-in-nothing");
  await s.send("comments.post", {
    id: "why",
    subject: { kind: "task", id: "task" },
    body: `[x](${workspaceAttachmentPath("ws-other", "file-in-nothing")})`,
  });
  await s.pass(60);
  expect(s.has("file-in-nothing")).toBe(false);
});

it("counts what comments from before this version refer to", async () => {
  const store = openNodeSqliteStore(":memory:");
  const { migrations: all } = TASKS_DO_MIGRATIONS;
  const migrations = all.slice(
    0,
    all.findIndex(({ name }) => name === "keep_task_comment_attachments"),
  );
  runNamespaceMigrations(store, [
    { ...TASKS_DO_MIGRATIONS, migrations },
    COLLAB_REVISIONS_MIGRATIONS,
  ]);
  const url = (id: string) => workspaceAttachmentPath(WORKSPACE, id);
  store.run(`INSERT INTO tasks (id, number, title, created_by, created_at, updated_at)
    VALUES ('old', 1, 'Old', 'ada', 1, 1)`);
  store.run(
    "INSERT INTO task_comment_threads (id, task_id) VALUES ('live', 'old'), ('dead', 'old')",
  );
  store.run(
    `INSERT INTO task_comments (id, thread_id, body, author_id, created_at, deleted_at)
     VALUES ('live', 'live', ?, 'ada', 1, NULL), ('dead', 'dead', ?, 'ada', 1, 2)`,
    `![a](${url("file-of-old")})`,
    `![a](${url("file-of-deleted")})`,
  );
  const s = await openStore(store);
  await s.upload("file-of-old");
  await s.upload("file-of-deleted");
  await s.pass(60);
  expect(s.has("file-of-old")).toBe(true);
  expect(s.has("file-of-deleted")).toBe(false);
});

it.each(subjects)(
  "applies the same permissions, resolution, deletion and retention on a %s",
  async (kind) => {
    const s = await openStore();
    const start = await createSubject(s, kind);
    const post = { id: "why", ...start, body: "Private question" };
    await expect(s.send("comments.post", post, "outsider")).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    const { seq } = await s.send("comments.post", post);
    const snapshot = async (accountId = "ada") => {
      const value = await s.kernel.pull({ accountId, sinceSeq: 0 });
      if (value.mode !== "snapshot") throw new Error("Expected snapshot");
      return (collection: string) =>
        value.collections.find((c) => c.collection === collection)?.items;
    };
    await expect(
      s.send("comments.edit", { id: "why", body: "Changed" }, "ada"),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await s.send("comments.edit", { id: "why", body: "Revised question" });
    expect((await snapshot())("comments")).toMatchObject([{ id: "why", body: "Revised question" }]);
    await s.send("comments.post", { id: "answer", body: "Because", threadId: "why" }, "ada");
    await expect(s.send("comments.edit", { id: "answer", body: "No" })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(s.send("comments.delete", { id: "answer" })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    const settle = (resolution: object | null) =>
      s.send("comments.setThreadResolution", { threadId: "why", resolution });
    await expect(settle({ conclusionId: "why" })).rejects.toMatchObject({
      code: "INVALID_MUTATION",
    });
    await settle({ conclusionId: "answer" });
    expect((await snapshot())("comment_threads")).toMatchObject([
      { resolution: { resolvedBy: "gus", conclusionId: "answer" } },
    ]);
    await settle(null);
    expect((await snapshot())("comment_threads")).toMatchObject([{ resolution: null }]);
    await settle({ conclusionId: null });
    await s.send("comments.post", { id: "again", body: "But", threadId: "why" });
    expect((await snapshot())("comment_threads")).toMatchObject([{ resolution: null }]);
    const reaction = { commentId: "why", emoji: "👍", reacted: true };
    await s.send("comments.setReaction", reaction);
    await s.send("comments.setReaction", reaction);
    expect((await snapshot())("comment_reactions")).toHaveLength(1);
    await s.send("comments.delete", { id: "why" }, "ada");
    const gone = await snapshot("gus");
    expect(gone("comments")).toContainEqual(expect.objectContaining({ id: "why", body: null }));
    expect(gone("comment_reactions")).toEqual([]);
    await s.send("comments.restore", { id: "why" }, "ada");
    expect((await snapshot())("comment_reactions")).toHaveLength(1);
    await s.send("comments.delete", { id: "why" });
    await s.send("comments.delete", { id: "again" });
    await s.send("comments.delete", { id: "answer" }, "ada");
    for (const accountId of ["gus", "ada"]) {
      const current = await snapshot(accountId);
      expect(current("comment_threads")).toEqual([]);
      expect(current("comments")).toEqual([]);
      const changes = await s.kernel.pull({ accountId, sinceSeq: seq });
      expect(changes.mode).toBe("delta");
      expect(JSON.stringify(changes)).not.toMatch(/Private question|Revised question|Because/);
    }
    await s.pass(31);
    await expect(s.send("comments.restore", { id: "why" })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  },
);
