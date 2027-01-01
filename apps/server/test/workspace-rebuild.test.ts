import "fake-indexeddb/auto";
import {
  COLLAB_CONTRACT_HEADER,
  COLLAB_CONTRACT_VERSION,
  collabRoomSyncPath,
  formatTaskDescriptionRoomId,
  formatDocumentBodyRoomId,
  markdownToYjsState,
  yjsStateToMarkdown,
} from "@sigo/collab/schema";
import { openNodeSqliteStore, runNamespaceMigrations } from "@sigo/sqlite-store";
import { TASKS_DO_MIGRATIONS } from "@sigo/tasks/server";
import {
  workspaceSyncRpcBasePath,
  WORKSPACE_SYNC_CONTRACT_HEADER,
  WORKSPACE_SYNC_CONTRACT_VERSION,
} from "@sigo/workspaces/contract";
import {
  createProjectsWorkspaceModule,
  WORKSPACE_STORE_KERNEL_MIGRATIONS,
} from "@sigo/workspaces/server";
import { afterEach, expect, test } from "vitest";
import { z } from "zod";

import { createTestAccount } from "./accounts.ts";
import { grantRpc } from "./grant-fixtures.ts";
import { startService, type TestService } from "./service.ts";
import { createWorkspace, headers } from "./workspace-members-helpers.ts";
import { addWorkspaceMember } from "./workspaces.ts";

let service: TestService | undefined;
afterEach(async () => {
  await service?.dispose();
  service = undefined;
});

async function setup() {
  const svc = await startService();
  service = svc;
  const d1 = await svc.d1();
  const owner = await createTestAccount(d1);
  const id = String((await createWorkspace(svc, owner)).id);
  const rpc = async (operation: string, args?: unknown) =>
    JSON.parse(await grantRpc(d1, id, operation, { subject: JSON.stringify(args) })) as unknown;
  const mutate = async (mutationId: string, type: string, payload: object, generation = 1) => {
    const result = await svc.fetch(workspaceSyncRpcBasePath(id) + "/mutate", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + owner.sessionToken,
        "Content-Type": "application/json",
        [WORKSPACE_SYNC_CONTRACT_HEADER]: String(WORKSPACE_SYNC_CONTRACT_VERSION),
        "x-sigo-recovery-generation": String(generation),
      },
      body: JSON.stringify({
        json: {
          recoveryGeneration: generation,
          mutationId,
          type,
          payload,
        },
      }),
    });
    requireSuccess(result);
  };
  const create = (task: string, accountId?: string, generation = 1) =>
    mutate(
      task,
      "tasks.create",
      { id: task, title: task, ...(accountId && { assignee: { kind: "member", accountId } }) },
      generation,
    );
  return { id, svc, d1, rpc, owner, create, mutate };
}

/** What the migrations after these versions added, so that a new one does not change this test. */
function addedSince(
  versions: Readonly<Record<string, number>>,
  sets = [WORKSPACE_STORE_KERNEL_MIGRATIONS, TASKS_DO_MIGRATIONS],
) {
  const isLater = (namespace: string, version: number) => version > (versions[namespace] ?? 0);
  const columnsOf = (migrations: typeof sets) => {
    const store = openNodeSqliteStore(":memory:");
    runNamespaceMigrations(store, migrations, { allowUnregisteredObjects: true });
    const rows = store.all(
      `SELECT t.name AS name, c.name AS field FROM sqlite_master t JOIN pragma_table_info(t.name) c
       WHERE t.type = 'table'`,
    );
    store.close();
    const columns = new Map<string, string[]>();
    for (const row of z.array(z.object({ name: z.string(), field: z.string() })).parse(rows))
      columns.set(row.name, [...(columns.get(row.name) ?? []), row.field]);
    return columns;
  };
  const before = columnsOf(
    sets.map((set) => ({
      ...set,
      migrations: set.migrations.filter(({ version }) => !isLater(set.namespace, version)),
    })),
  );
  const now = [...columnsOf(sets)];
  return {
    migrations: sets.flatMap(({ namespace, migrations }) =>
      migrations
        .filter(({ version }) => isLater(namespace, version))
        .map(({ version }) => `${namespace}/${String(version)}`),
    ),
    tables: now.map(([name]) => name).filter((name) => !before.has(name)),
    columns: Object.fromEntries(
      now.map(([name, fields]) => [name, fields.filter((it) => !before.get(name)?.includes(it))]),
    ),
  };
}

function requireSuccess(response: Response) {
  if (response.status !== 200)
    throw new Error("Recovery fixture request failed with status " + response.status);
}

type Fixture = Awaited<ReturnType<typeof setup>>;

async function prepare(
  repair = false,
  pause = false,
  beforeCapture?: (fixture: Fixture) => Promise<void>,
) {
  const fixture = await setup();
  const { id, create, rpc, owner, svc, d1 } = fixture;
  const member = repair ? await createTestAccount(d1) : null;
  if (member) await addWorkspaceMember(d1, id, member);
  await create("first", member?.accountId);
  const response = await svc.fetch(collabRoomSyncPath(id, formatTaskDescriptionRoomId("first")), {
    method: "POST",
    headers: {
      [COLLAB_CONTRACT_HEADER]: String(COLLAB_CONTRACT_VERSION),
      Authorization: "Bearer " + owner.sessionToken,
      "Content-Type": "application/json",
      "x-sigo-recovery-generation": "1",
    },
    body: JSON.stringify({
      generation: 1,
      update: Buffer.from(markdownToYjsState("Original description")).toString("base64"),
    }),
  });
  expect(response.status).toBe(200);
  const documentId = crypto.randomUUID();
  if (member) {
    const result = await svc.fetch(workspaceSyncRpcBasePath(id) + "/mutate", {
      method: "POST",
      headers: {
        ...headers(owner.sessionToken),
        [WORKSPACE_SYNC_CONTRACT_HEADER]: String(WORKSPACE_SYNC_CONTRACT_VERSION),
        "x-sigo-recovery-generation": "1",
      },
      body: JSON.stringify({
        json: {
          recoveryGeneration: 1,
          mutationId: documentId,
          type: "documents.create",
          payload: { id: documentId, title: "Plan" },
        },
      }),
    });
    requireSuccess(result);
    const body = await svc.fetch(collabRoomSyncPath(id, formatDocumentBodyRoomId(documentId)), {
      method: "POST",
      headers: {
        ...headers(owner.sessionToken),
        [COLLAB_CONTRACT_HEADER]: String(COLLAB_CONTRACT_VERSION),
        "x-sigo-recovery-generation": "1",
      },
      body: JSON.stringify({
        generation: 1,
        update: Buffer.from(markdownToYjsState("Needle in the recovered text")).toString("base64"),
      }),
    });
    requireSuccess(body);
  }
  await beforeCapture?.(fixture);
  const point = z.looseObject({ rooms: z.array(z.unknown()) }).parse(await rpc("capture"));
  await create("later");
  const command = {
    type: "freeze",
    bindingId: id,
    recoveryGeneration: 1,
    operationId: crypto.randomUUID(),
  };
  let grantHash: string | undefined;
  if (member) {
    if (pause) {
      await grantRpc(d1, id, "setMemberPaused", { subject: member.accountId, applied: true });
      await d1
        .prepare("UPDATE workspace_memberships SET paused=0 WHERE workspace_id=? AND account_id=?")
        .bind(id, member.accountId)
        .run();
    } else {
      const response = await svc.fetch(
        "/v1/workspaces/" + id + "/members/" + member.accountId + "/role",
        {
          method: "PUT",
          headers: headers(owner.sessionToken),
          body: JSON.stringify({ role: "guest" }),
        },
      );
      requireSuccess(response);
    }
    const current = z.object({ hash: z.string() }).parse(await rpc("evidence"));
    grantHash = z.object({ grantHash: z.string() }).parse(
      await rpc("repair", {
        ...command,
        grantHash: current.hash,
        pointGrantHash: point["grantHash"],
        registry: point["registry"],
        pointGrants: point["grants"],
        digest: "a".repeat(64),
      }),
    ).grantHash;
  } else await rpc("recovery", command);
  const frozen = await rpc("recovery", command);
  expect(frozen).toMatchObject({ phase: "frozen" });
  /** Rebuilds the candidate and puts it in the place of the frozen Workspace. */
  const recover = async (older?: ReturnType<typeof addedSince> & { retiredProject?: string }) => {
    const { bindingId } = z
      .object({ bindingId: z.string() })
      .parse(await rpc("rebuild", { point, frozen, older }));
    expect(await rpc("install", { ...command, grantHash, digest: "a".repeat(64) })).toMatchObject({
      grantHash,
    });
    const expiresAt = Date.now() + 60000;
    expect(await rpc("recovery", { ...command, type: "switch", expiresAt })).toMatchObject({
      phase: "smoke",
      bindingId,
    });
    expect(
      await rpc("recovery", {
        ...command,
        type: "open",
        expiresAt,
        bindingId,
        recoveryGeneration: 2,
      }),
    ).toMatchObject({ phase: "open" });
  };
  const items = async (collection: string) => {
    const pull = await svc.fetch(workspaceSyncRpcBasePath(id) + "/pull", {
      method: "POST",
      headers: {
        ...headers(owner.sessionToken),
        "x-sigo-recovery-generation": "2",
        [WORKSPACE_SYNC_CONTRACT_HEADER]: String(WORKSPACE_SYNC_CONTRACT_VERSION),
      },
      body: JSON.stringify({ json: { sinceSeq: 0, recoveryGeneration: 2 } }),
    });
    expect(pull.status).toBe(200);
    const { json } = z
      .object({
        json: z.object({
          collections: z.array(z.object({ collection: z.string(), items: z.array(z.unknown()) })),
        }),
      })
      .parse(await pull.json());
    return json.collections.find((row) => row.collection === collection)?.items;
  };
  return { ...fixture, point, frozen, documentId, member, recover, items };
}

test("rebuilds an isolated candidate from one point excluding later Tasks", async () => {
  const { rpc, point, frozen } = await prepare();
  const result = await rpc("rebuild", { point, frozen });
  expect(result).toMatchObject({
    recoveryGeneration: 2,
    tasks: 1,
    rooms: 1,
    digest: "a".repeat(64),
  });
  expect(await rpc("recovery", { type: "status" })).toEqual(frozen);
});

test("rejects damaged rows or missing history and keeps the original frozen", async () => {
  const { rpc, point, frozen } = await prepare();
  await expect(rpc("rebuild", { point: { ...point, rooms: [] }, frozen })).rejects.toThrow(
    "Missing recovery room",
  );
  for (const [fault, message] of [
    ["migration", "Unreviewed recovery migration"],
    ["gap", "Unreviewed recovery migration"],
    ["body", "Missing recovery page"],
    ["number", "Invalid Task number"],
    ["tree", "Invalid recovery tree"],
    ["history", "Missing recovery file"],
  ]) {
    await expect(rpc("rebuild", { point, frozen, fault })).rejects.toThrow(message);
  }
  expect(await rpc("recovery", { type: "status" })).toEqual(frozen);
});

test.each(["demoted", "paused"])("rebuilds grants for a %s Member", async (state) => {
  const { id, owner, svc, create, documentId, member, recover, items } = await prepare(
    true,
    state === "paused",
  );
  await recover();
  const auth = { ...headers(owner.sessionToken), "x-sigo-recovery-generation": "2" };
  if (!member) throw new Error("Missing Member");
  const access = await svc.fetch(`/v1/workspaces/${id}`, {
    headers: headers(member.sessionToken),
  });
  expect(access.status).toBe(state === "paused" ? 404 : 200);
  expect(await access.json()).toMatchObject(
    state === "paused" ? { code: "MEMBER_PAUSED" } : { id },
  );
  expect(await items("tasks")).toMatchObject([
    {
      id: "first",
      number: 1,
      assignee: state === "paused" ? { kind: "member", accountId: member.accountId } : null,
      descriptionMarkdown: "Original description",
    },
  ]);
  const reopened = await svc.fetch(collabRoomSyncPath(id, formatTaskDescriptionRoomId("first")), {
    method: "POST",
    headers: { ...auth, [COLLAB_CONTRACT_HEADER]: String(COLLAB_CONTRACT_VERSION) },
    body: JSON.stringify({ generation: 1 }),
  });
  expect(reopened.status).toBe(200);
  const { update } = z.object({ update: z.string() }).parse(await reopened.json());
  expect(yjsStateToMarkdown(Buffer.from(update, "base64"))).toBe("Original description");
  const search = await svc.fetch(workspaceSyncRpcBasePath(id) + "/query", {
    method: "POST",
    headers: {
      ...auth,
      [WORKSPACE_SYNC_CONTRACT_HEADER]: String(WORKSPACE_SYNC_CONTRACT_VERSION),
    },
    body: JSON.stringify({
      json: {
        type: "documents.search",
        payload: { query: "Needle", limit: 5 },
        recoveryGeneration: 2,
      },
    }),
  });
  expect(await search.json()).toMatchObject({ json: { result: { hits: [{ documentId }] } } });
  await create("next", undefined, 2);
  expect(await items("tasks")).toEqual(
    expect.arrayContaining([expect.objectContaining({ id: "next", number: 1025 })]),
  );
});

test("restores a point from before the latest migrations and brings it up to date", async () => {
  const { mutate, recover, items } = await prepare(true, false, ({ mutate }) =>
    mutate("batch", "tasks.createMany", {
      tasks: [
        { id: "parent", title: "Parent" },
        { id: "child", title: "Child", parentTaskId: "parent" },
      ],
    }),
  );
  await recover(addedSince({ tasks: 39, "workspace-store": 16 }));
  const tasks = await items("tasks");
  expect(tasks).toHaveLength(3);
  expect(tasks).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: "first", descriptionMarkdown: "Original description" }),
      expect.objectContaining({ id: "child", parentTaskId: "parent" }),
    ]),
  );
  // The point still had the former name. The migration after it renamed the status.
  expect(await items("task_statuses")).toEqual(
    expect.arrayContaining([expect.objectContaining({ id: "status_planned", name: "Todo" })]),
  );
  // Loading rows is not an edit, so the batch can still be undone.
  await mutate("undo", "tasks.createMany", { undoOperationId: "batch" }, 2);
  expect(await items("tasks")).toMatchObject([{ id: "first" }]);
});

test("recovers the pinned Project body and seeds its root Document on first open", async () => {
  const projectId = crypto.randomUUID();
  const { id, owner, svc, recover, items } = await prepare(true, false, ({ mutate }) =>
    mutate("project", "projects.create", { id: projectId, name: "Launch" }),
  );
  // The fixture restores brief_markdown itself. Compare the remaining Project migrations
  // on empty stores so future tables and columns are also removed from the old point.
  const projects = [createProjectsWorkspaceModule().migrations].flatMap((sets) => sets ?? []);
  const sets = [WORKSPACE_STORE_KERNEL_MIGRATIONS];
  for (const set of projects) {
    sets.push({
      ...set,
      migrations: set.migrations.filter(({ version }) => version !== 10),
    });
  }
  const older = addedSince({ projects: 9, "workspace-store": Infinity }, sets);
  await recover({
    ...older,
    migrations: ["projects/10", ...older.migrations],
    retiredProject: projectId,
  });
  const documents = z
    .array(
      z.object({
        id: z.uuid(),
        projectId: z.uuid().nullable(),
        parentId: z.string().nullable(),
        title: z.string(),
      }),
    )
    .parse(await items("documents"));
  const document = documents.find((row) => row.projectId === projectId);
  if (!document) throw new Error("Missing recovered Document.");
  expect(document).toMatchObject({ projectId, parentId: null, title: "Launch" });
  const auth = { ...headers(owner.sessionToken), "x-sigo-recovery-generation": "2" };
  const read = async () => {
    const response = await svc.fetch(workspaceSyncRpcBasePath(id) + "/query", {
      method: "POST",
      headers: {
        ...auth,
        [WORKSPACE_SYNC_CONTRACT_HEADER]: String(WORKSPACE_SYNC_CONTRACT_VERSION),
      },
      body: JSON.stringify({
        json: { type: "documents.get", payload: document.id, recoveryGeneration: 2 },
      }),
    });
    expect(await response.json()).toMatchObject({
      json: { result: { markdown: "Original description" } },
    });
  };
  await read();
  const room = await svc.fetch(collabRoomSyncPath(id, formatDocumentBodyRoomId(document.id)), {
    method: "POST",
    headers: { ...auth, [COLLAB_CONTRACT_HEADER]: String(COLLAB_CONTRACT_VERSION) },
    body: JSON.stringify({ generation: 1 }),
  });
  expect(room.status).toBe(200);
  const { update } = z.object({ update: z.string() }).parse(await room.json());
  expect(yjsStateToMarkdown(Buffer.from(update, "base64"))).toBe("Original description");
  await read();
});
