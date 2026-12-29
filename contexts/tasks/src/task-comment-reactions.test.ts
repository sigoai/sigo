import { openNodeSqliteStore } from "@sigo/sqlite-store";
import { WorkspaceStoreKernel } from "@sigo/workspaces/server";
import { expect, it, onTestFinished } from "vitest";

import { createTasksWorkspaceModule } from "./server.ts";

// Emoji reactions to the comments of a Task (ADR-0112, decision 0215).

const DAY = 24 * 60 * 60 * 1000;

/** Ada owns the Workspace, Bea is a member, Gus is a guest. Ada asks "why", Bea answers "because". */
async function openDiscussion() {
  const store = openNodeSqliteStore(":memory:");
  onTestFinished(() => store.close());
  let now = 1_000;
  const kernel = new WorkspaceStoreKernel({
    verifyOutgoing: true,
    store,
    now: () => now,
    modules: [createTasksWorkspaceModule()],
  });
  await kernel.applyRosterSnapshot({
    workspaceId: "payments",
    workspaceKey: "PAY",
    deletedAt: null,
    rosterVersion: 1,
    members: [
      { accountId: "ada", name: "Ada", role: "owner" },
      { accountId: "bea", name: "Bea", role: "member" },
      { accountId: "gus", name: "Gus", role: "guest" },
    ],
  });
  const send = (accountId: string, type: string, payload: object) =>
    kernel.executeMutation({
      type,
      payload,
      accountId,
      mutationId: crypto.randomUUID(),
    });
  await send("ada", "tasks.create", { id: "task", title: "Pay suppliers" });
  await send("ada", "comments.post", {
    id: "why",
    subject: { kind: "task" as const, id: "task" },
    body: "Why now?",
  });
  await send("bea", "comments.post", { id: "because", threadId: "why", body: "They asked." });
  const pull = (sinceSeq: number) => kernel.pull({ accountId: "gus", sinceSeq });
  return {
    store,
    send,
    react: (accountId: string, commentId: string, emoji: string, reacted = true) =>
      send(accountId, "comments.setReaction", { commentId, emoji, reacted }),
    /** Every reaction that a new replica gets, as `comment emoji person`. */
    reactions: async () => {
      const pulled = await pull(0);
      if (pulled.mode !== "snapshot") throw new Error("Expected a snapshot.");
      const rows = pulled.collections.find(({ collection }) => collection === "comment_reactions")
        ?.items as { commentId: string; emoji: string; accountName: string }[];
      return rows
        .map(({ commentId, emoji, accountName }) => `${commentId} ${emoji} ${accountName}`)
        .toSorted();
    },
    /** What a replica that has everything up to `seq` is told about reactions. */
    news: async (seq: number) => {
      const pulled = await pull(seq);
      if (pulled.mode !== "delta") throw new Error("Expected a delta.");
      return pulled.changes.filter(({ collection }) => collection === "comment_reactions");
    },
    seq: async () => (await pull(0)).seq,
    advance: async (ms: number) => {
      now += ms;
      await kernel.onAlarm();
    },
  };
}

it("keeps one reaction of a person for each emoji, until they take it back", async () => {
  const f = await openDiscussion();
  const start = await f.seq();
  const first = await f.react("ada", "because", "👍");
  await f.react("ada", "because", "👍");
  await f.react("ada", "because", "🎉");
  await f.react("bea", "because", "👍");
  expect(await f.reactions()).toEqual(["because 🎉 Ada", "because 👍 Ada", "because 👍 Bea"]);
  const [told, ...others] = await f.news(start);
  expect(others).toHaveLength(2);
  expect(told).toMatchObject({
    op: "upsert",
    entityId: "👍:ada:because",
    payload: {
      id: "👍:ada:because",
      subject: { kind: "task" as const, id: "task" },
      commentId: "because",
      emoji: "👍",
      accountId: "ada",
      accountName: "Ada",
      createdAt: 1_000,
    },
  });
  expect(first.changes).toHaveLength(1);

  const before = await f.seq();
  await f.react("ada", "because", "👍", false);
  await f.react("ada", "because", "👍", false);
  expect(await f.reactions()).toEqual(["because 🎉 Ada", "because 👍 Bea"]);
  expect(await f.news(before)).toMatchObject([
    { op: "delete", entityId: "👍:ada:because", payload: null },
  ]);
});

it("lets a Guest react to a comment and to a reply", async () => {
  const f = await openDiscussion();
  await f.react("gus", "why", "👀");
  await f.react("gus", "because", "👀");
  expect(await f.reactions()).toEqual(["because 👀 Gus", "why 👀 Gus"]);
});

it("accepts one emoji, however many characters it takes, and nothing else", async () => {
  const f = await openDiscussion();
  const accepted = ["❤️", "👍🏽", "👩‍👩‍👧‍👦", "🏴‍☠️", "🇯🇵", "1️⃣", "✅"];
  for (const emoji of accepted) await f.react("ada", "why", emoji);
  expect(await f.reactions()).toHaveLength(accepted.length);
  // The heart without its selector is text, and would count beside the emoji.
  for (const emoji of ["", " ", "a", "1", "ok", "👍👍", "👍 ", "👍ok", "❤", "\u200D", "<b>", "🇯"]) {
    await expect(f.react("ada", "why", emoji)).rejects.toMatchObject({
      code: "INVALID_MUTATION",
    });
  }
});

it("takes the reactions away with their comment and brings them back with it", async () => {
  const f = await openDiscussion();
  await f.react("ada", "because", "👍");
  await f.react("gus", "why", "🎉");
  const all = await f.reactions();
  const before = await f.seq();
  // The place of the first comment stays, without its reactions.
  await f.send("ada", "comments.delete", { id: "why" });
  expect(await f.reactions()).toEqual(["because 👍 Ada"]);
  expect(await f.news(before)).toMatchObject([{ op: "delete", entityId: "🎉:gus:why" }]);
  await f.send("bea", "comments.delete", { id: "because" });
  expect(await f.reactions()).toEqual([]);

  const deleted = await f.seq();
  await f.send("bea", "comments.restore", { id: "because" });
  expect(await f.news(deleted)).toMatchObject([{ op: "upsert", entityId: "👍:ada:because" }]);
  await f.send("ada", "comments.restore", { id: "why" });
  expect(await f.reactions()).toEqual(all);
});

it("keeps a reaction that comes after the deletion for when the comment is back", async () => {
  const f = await openDiscussion();
  await f.react("gus", "because", "👍");
  await f.send("bea", "comments.delete", { id: "because" });
  const before = await f.seq();
  await f.react("ada", "because", "🎉");
  await f.react("gus", "because", "👍", false);
  expect(await f.news(before)).toEqual([]);
  expect(await f.reactions()).toEqual([]);
  await f.send("bea", "comments.restore", { id: "because" });
  expect(await f.reactions()).toEqual(["because 🎉 Ada"]);
});

it("refuses a reaction to what is not there, or is in a deleted Task", async () => {
  const f = await openDiscussion();
  await expect(f.react("ada", "unknown", "👍")).rejects.toMatchObject({ code: "NOT_FOUND" });
  await f.send("ada", "tasks.delete", { id: "task" });
  await expect(f.react("bea", "why", "👍")).rejects.toMatchObject({
    code: "CONFLICT",
    data: { reason: "task_deleted" },
  });
});

it("forgets the reactions with the text of a deleted comment", async () => {
  const f = await openDiscussion();
  await f.react("ada", "because", "👍");
  await f.react("ada", "why", "👍");
  await f.send("bea", "comments.delete", { id: "because" });
  await f.advance(30 * DAY);
  expect(f.store.all("SELECT comment_id FROM comment_reactions")).toEqual([{ comment_id: "why" }]);
});

it("takes the reactions off every replica when their Task is purged", async () => {
  const f = await openDiscussion();
  await f.react("ada", "why", "👍");
  await f.send("ada", "tasks.delete", { id: "task" });
  const before = await f.seq();
  await f.advance(30 * DAY);
  expect(await f.news(before)).toMatchObject([{ op: "delete", entityId: "👍:ada:why" }]);
  expect(await f.reactions()).toEqual([]);
  expect(f.store.all("SELECT * FROM comment_reactions")).toEqual([]);
});
