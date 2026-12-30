// A client that still speaks sync contract v4, such as Desktop 0.1.36, against the built sigo-server.
// Every answer is checked with the exported v4 contract, not with the schemas of this version.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  WORKSPACE_SYNC_CONTRACT_HEADER,
  WORKSPACE_SYNC_CONTRACT_VERSION,
  workspaceSyncRpcBasePath,
} from "@sigo/workspaces/contract";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";

import { createTestAccount } from "./accounts.ts";
import { createWorkspaceViaApi } from "./collab-room-helpers.ts";
import { startService, type TestService } from "./service.ts";

const jsonSchema = z.record(z.string(), z.unknown());
const v4 = z
  .object({
    collections: z.record(z.string(), jsonSchema),
    mutations: z.record(z.string(), z.object({ result: jsonSchema })),
  })
  .parse(
    JSON.parse(
      readFileSync(
        fileURLToPath(
          new URL("../../../contexts/workspaces/sync-contract/v4.json", import.meta.url).href,
        ),
        "utf8",
      ),
    ),
  );
const COMMENT_COLLECTIONS = [
  "task_comment_threads",
  "task_comments",
  "task_comment_reactions",
  "task_followers",
  "task_updates",
];

const changeSchema = z.object({
  collection: z.string(),
  op: z.enum(["upsert", "delete"]),
  entityId: z.string(),
  payload: z.unknown(),
});
type Change = z.infer<typeof changeSchema>;

let service: TestService | undefined;
afterEach(async () => {
  await service?.dispose();
  service = undefined;
});

async function openWorkspace() {
  const started = await startService();
  service = started;
  const owner = await createTestAccount(await started.d1(), {
    name: "Alice",
    email: "alice@example.com",
  });
  const workspace = await createWorkspaceViaApi(started, owner.sessionToken, {
    name: "Payments",
    key: "PAY",
  });
  const client = (version: number) => {
    const call = async (procedure: string, input: object): Promise<unknown> => {
      const response = await started.fetch(
        `${workspaceSyncRpcBasePath(workspace.id)}/${procedure}`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${owner.sessionToken}`,
            "Content-Type": "application/json",
            [WORKSPACE_SYNC_CONTRACT_HEADER]: String(version),
            ...(version >= 6 && { "x-sigo-recovery-generation": "1" }),
          },
          body: JSON.stringify({
            json: version >= 6 ? { ...input, recoveryGeneration: 1 } : input,
          }),
        },
      );
      const text = await response.text();
      if (response.status !== 200) throw new Error(`${procedure} failed: ${text}`);
      return z.object({ json: z.unknown() }).parse(JSON.parse(text)).json;
    };
    return {
      mutate: async (type: string, payload: unknown, mutationId: string = crypto.randomUUID()) =>
        z
          .object({ seq: z.number(), result: z.unknown(), changes: z.array(changeSchema) })
          .parse(await call("mutate", { mutationId, type, payload })),
      query: (type: string, payload: unknown) => call("query", { type, payload }),
      snapshot: async () => {
        const pulled = z
          .object({
            collections: z.array(z.object({ collection: z.string(), items: z.array(z.unknown()) })),
          })
          .parse(await call("pull", { sinceSeq: 0 }));
        return Object.fromEntries(
          pulled.collections.map(({ collection, items }) => [collection, items]),
        );
      },
      changesSince: async (sinceSeq: number) =>
        z.object({ changes: z.array(changeSchema) }).parse(await call("pull", { sinceSeq }))
          .changes,
    };
  };
  return { old: client(4), current: client(WORKSPACE_SYNC_CONTRACT_VERSION) };
}

function expectV4Row(collection: string, row: unknown) {
  const schema = v4.collections[collection];
  if (!schema) throw new Error(`v4 has no collection ${collection}.`);
  expect(z.fromJSONSchema(schema).safeParse(row).error).toBeUndefined();
}

function expectV4Changes(changes: readonly Change[]) {
  for (const { collection, op, payload } of changes) {
    expect(Object.keys(v4.collections)).toContain(collection);
    if (op === "upsert") expectV4Row(collection, payload);
  }
}

it("lets a v4 client discuss a Task, and answers it in v4 shapes only", async () => {
  const { old, current } = await openWorkspace();
  const run = async (type: string, payload: unknown, mutationId?: string) => {
    const output = await old.mutate(type, payload, mutationId);
    const contract = v4.mutations[type];
    if (!contract) throw new Error(`v4 has no mutation ${type}.`);
    expect(z.fromJSONSchema(contract.result).safeParse(output.result).error).toBeUndefined();
    expectV4Changes(output.changes);
    return output;
  };

  const { seq } = await run("tasks.create", { id: "task", title: "Pay suppliers" });
  const first = { id: "why", taskId: "task", body: "Why now?" };
  const posted = await run("tasks.postComment", first, "post-1");
  expect(posted.result).toMatchObject({ comment: { id: "why", taskId: "task" } });
  // The same request again, after an answer that never arrived.
  expect((await run("tasks.postComment", first, "post-1")).result).toEqual(posted.result);
  await run("tasks.postComment", { id: "because", threadId: "why", body: "They asked." });
  await run("tasks.editComment", { id: "because", body: "They asked twice." });
  await run("tasks.setCommentReaction", { commentId: "why", emoji: "👍", reacted: true });
  await run("tasks.setCommentThreadResolution", {
    threadId: "why",
    resolution: { conclusionId: "because" },
  });
  await run("tasks.deleteComment", { id: "because" });
  await run("tasks.restoreComment", { id: "because" });
  await run("tasks.setFollowing", { taskId: "task", following: false });
  await run("tasks.setFollowing", { taskId: "task", following: true });
  await run("tasks.markUpdatesRead", { taskIds: ["task"], through: 1 }, "read-1");
  await run("tasks.undoMarkUpdatesRead", { operationId: "read-1" });

  const snapshot = await old.snapshot();
  expect(Object.keys(snapshot)).toEqual(expect.arrayContaining(COMMENT_COLLECTIONS));
  for (const collection of COMMENT_COLLECTIONS)
    for (const row of snapshot[collection] ?? []) expectV4Row(collection, row);
  expect(snapshot["task_comments"]).toHaveLength(2);
  // Deleting the conclusion took it from the thread.
  expect(snapshot["task_comment_threads"]).toMatchObject([
    { id: "why", taskId: "task", resolution: { conclusionId: null } },
  ]);
  expect(snapshot["task_followers"]).toMatchObject([{ taskId: "task" }]);

  const changes = await old.changesSince(seq);
  expectV4Changes(changes);
  // Follower ids have no subject kind in v4, also when only the id is sent.
  const followers = changes.filter(({ collection }) => collection === "task_followers");
  expect(followers.map(({ op }) => op)).toContain("delete");
  for (const { entityId } of followers) expect(entityId).toMatch(/^task:[^:]+$/);

  // `sigo task view` needs `taskId` in every thread and comment.
  expect(await old.query("tasks.getContext", { taskId: "task" })).toMatchObject({
    result: {
      commentThreads: [
        { id: "why", taskId: "task", comments: [{ taskId: "task" }, { taskId: "task" }] },
      ],
    },
  });
  expect((await current.snapshot())["comments"]).toMatchObject([
    { subject: { kind: "task", id: "task" } },
    { subject: { kind: "task", id: "task" } },
  ]);
});

it("keeps the discussion of a Document from a v4 client", async () => {
  const { old, current } = await openWorkspace();
  const { seq } = await current.mutate("documents.create", {
    id: "11111111-1111-4111-8111-111111111111",
    title: "Plan",
  });
  const subject = { kind: "document", id: "11111111-1111-4111-8111-111111111111" };
  await current.mutate("comments.setFollowing", { subject, following: false });
  await current.mutate("comments.setFollowing", { subject, following: true });
  expect((await current.snapshot())["comment_followers"]).toMatchObject([{ subject }]);
  expect((await old.snapshot())["task_followers"]).toEqual([]);
  const followers = (await old.changesSince(seq)).filter(
    ({ collection }) => collection === "task_followers",
  );
  expect(followers.length).toBeGreaterThan(0);
  expect(followers.every(({ op }) => op === "delete")).toBe(true);
});
