import { openNodeSqliteStore } from "@sigo/sqlite-store";
import { syncChangeFor, WorkspaceStoreKernel } from "@sigo/workspaces/server";
import { expect, it, onTestFinished } from "vitest";

import {
  ALL_TASKS_VIEW,
  BUILT_IN_TASK_VIEWS,
  DEFAULT_TASK_STATUSES,
  DEFAULT_TASK_VIEW_DEFINITION,
  buildTaskLabelIndex,
  hasActiveTaskFilters,
  queryTasks,
  sameTaskViewDefinition,
  type TaskRow,
} from "./contract.ts";
import { createTasksWorkspaceModule } from "./server.ts";

const DAY = 24 * 60 * 60 * 1000;
const definition = DEFAULT_TASK_VIEW_DEFINITION;
type Broadcast = Parameters<typeof syncChangeFor>[0];

async function openWorkspace() {
  const store = openNodeSqliteStore(":memory:");
  onTestFinished(() => store.close());
  const broadcasts: Broadcast[] = [];
  let now = 1_000;
  const kernel = new WorkspaceStoreKernel({
    verifyOutgoing: true,
    store,
    now: () => now,
    modules: [createTasksWorkspaceModule()],
    onBroadcastChanges: (changes) => broadcasts.push(...changes),
  });
  const roster = (rosterVersion: number, accounts: readonly string[]) =>
    kernel.applyRosterSnapshot({
      workspaceId: "payments",
      workspaceKey: "PAY",
      deletedAt: null,
      rosterVersion,
      members: accounts.map((accountId) => ({
        accountId,
        name: accountId,
        role: accountId === "ada" ? "owner" : accountId === "gus" ? "guest" : "member",
      })),
    });
  await roster(1, ["ada", "bea", "gus"]);
  const mutate = (accountId: string, type: string, payload: unknown, mutationId?: string) =>
    kernel.executeMutation({
      type,
      payload,
      accountId,
      mutationId: mutationId ?? crypto.randomUUID(),
    });
  const create = (accountId: string, id: string, visibility: "private" | "workspace") =>
    mutate(accountId, "taskViews.create", { id, name: id, visibility, definition, sortKey: "V" });
  const views = async (accountId: string) => {
    const pulled = await kernel.pull({ accountId, sinceSeq: 0 });
    if (pulled.mode !== "snapshot") throw new Error("Expected a snapshot.");
    return pulled.collections.find(({ collection }) => collection === "task_views")?.items ?? [];
  };
  return {
    kernel,
    roster,
    mutate,
    create,
    views,
    broadcasts,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

it("keeps a private View from every other member in snapshots, deltas and broadcasts", async () => {
  const f = await openWorkspace();
  const before = (await f.create("ada", "shared", "workspace")).seq;
  const ack = await f.create("ada", "secret-plan", "private");

  expect(ack.changes).toMatchObject([{ op: "upsert", payload: { name: "secret-plan" } }]);
  expect(await f.views("ada")).toHaveLength(2);
  expect(await f.views("bea")).toMatchObject([{ id: "shared" }]);
  expect(await f.views("gus")).toMatchObject([{ id: "shared" }]);

  // The sequence stays without a gap, and the withheld change says nothing about the View.
  const withheld = {
    seq: ack.seq,
    collection: "task_views",
    op: "delete",
    entityId: "secret-plan",
    payload: null,
    actorAccountId: null,
    createdAt: 1_000,
  };
  const delta = await f.kernel.pull({ accountId: "bea", sinceSeq: before });
  expect(delta).toMatchObject({ mode: "delta", seq: ack.seq });
  expect(delta.mode === "delta" && delta.changes).toEqual([withheld]);
  const sent = f.broadcasts.at(-1);
  expect(sent && syncChangeFor(sent, "bea")).toEqual(withheld);
  expect(sent && syncChangeFor(sent, "ada")).toMatchObject({ op: "upsert" });
});

it("takes a shared View off other devices when its creator makes it private", async () => {
  const f = await openWorkspace();
  const created = await f.create("bea", "bugs", "workspace");
  await expect(
    f.mutate("ada", "taskViews.update", { id: "bugs", visibility: "private" }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });

  await f.mutate("bea", "taskViews.update", { id: "bugs", visibility: "private" });
  expect(await f.kernel.pull({ accountId: "ada", sinceSeq: created.seq })).toMatchObject({
    changes: [{ op: "delete", entityId: "bugs" }],
  });
  expect(await f.views("ada")).toEqual([]);
  for (const type of ["taskViews.update", "taskViews.delete"]) {
    await expect(f.mutate("ada", type, { id: "bugs" })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  }
});

it("lets every member change a shared View, and no Guest", async () => {
  const f = await openWorkspace();
  await f.create("ada", "bugs", "workspace");
  await f.mutate("bea", "taskViews.update", {
    id: "bugs",
    name: "Open bugs",
    definition: { ...definition, layout: "kanban" },
  });
  expect(await f.views("gus")).toMatchObject([
    { name: "Open bugs", definition: { layout: "kanban" }, createdBy: "ada", updatedBy: "bea" },
  ]);
  await expect(f.create("gus", "mine", "private")).rejects.toMatchObject({
    code: "GUEST_READ_ONLY",
  });
});

it("restores a deleted View until its window ends", async () => {
  const f = await openWorkspace();
  await f.create("ada", "bugs", "workspace");
  await f.create("ada", "other", "workspace");
  await f.mutate("bea", "taskViews.delete", { id: "bugs" });
  expect(await f.views("ada")).toMatchObject([{ id: "other" }]);
  await f.mutate("bea", "taskViews.restore", { id: "bugs" });
  expect(await f.views("ada")).toHaveLength(2);

  await f.mutate("bea", "taskViews.delete", { id: "bugs" });
  f.advance(31 * DAY);
  await f.mutate("bea", "taskViews.delete", { id: "other" });
  await expect(f.mutate("bea", "taskViews.restore", { id: "bugs" })).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
});

it("removes a departed member's private Views and keeps what they shared", async () => {
  const f = await openWorkspace();
  await f.create("bea", "shared", "workspace");
  await f.create("bea", "secret", "private");
  await f.roster(2, ["ada"]);
  await f.roster(3, ["ada", "bea"]);
  expect(await f.views("bea")).toMatchObject([{ id: "shared", createdBy: "bea" }]);
});

it("limits shared Views and each member's private Views apart from each other", async () => {
  const f = await openWorkspace();
  for (let index = 0; index < 50; index += 1) await f.create("ada", `p${String(index)}`, "private");
  await expect(f.create("ada", "one-more", "private")).rejects.toMatchObject({
    code: "INVALID_MUTATION",
  });
  await f.create("ada", "shared", "workspace");
  await f.create("bea", "hers", "private");
});

const row = (id: string, statusId: string, change: Partial<TaskRow> = {}): TaskRow => ({
  id,
  number: null,
  identifier: null,
  title: id,
  statusId,
  priority: "none",
  assignee: null,
  dueDate: null,
  descriptionMarkdown: "",
  descriptionSource: "client",
  projectId: null,
  parentTaskId: null,
  subTaskOrderKey: null,
  manualOrderKey: "V",
  labelIds: [],
  createdBy: "ada",
  createdAt: 1,
  updatedAt: 1,
  deletedAt: null,
  deletedBy: null,
  ...change,
});

it("shows each built-in View's Tasks, with My tasks following whoever looks", () => {
  const tasks = [
    row("idea", "status_backlog"),
    row("next", "status_planned", { assignee: { kind: "member", accountId: "ada" } }),
    row("now", "status_in_progress", { assignee: { kind: "member", accountId: "bea" } }),
    row("done", "status_accepted", { assignee: { kind: "member", accountId: "ada" } }),
  ];
  const shown = (viewId: string, currentAccountId: string | null) =>
    queryTasks({
      tasks,
      currentAccountId,
      filters: BUILT_IN_TASK_VIEWS.find(({ id }) => id === viewId)?.definition.filters,
    })
      .groups.flatMap((group) => group.tasks.map(({ id }) => id))
      .toSorted();
  expect(shown("all", "ada")).toEqual(["done", "idea", "next", "now"]);
  expect(shown("mine", "ada")).toEqual(["done", "next"]);
  expect(shown("mine", "bea")).toEqual(["now"]);
  expect(shown("mine", null)).toEqual([]);
  expect(shown("active", "ada")).toEqual(["next", "now"]);
  expect(shown("backlog", "ada")).toEqual(["idea"]);
});

it("keeps Tasks with a direct sub-task that is not deleted, whatever else filters the list", () => {
  const tasks = [
    row("root", "status_planned", { priority: "high" }),
    row("middle", "status_planned", { parentTaskId: "root" }),
    row("leaf", "status_planned", { parentTaskId: "middle" }),
    row("finished", "status_in_review", { priority: "high" }),
    row("done", "status_accepted", { parentTaskId: "finished" }),
    row("given-up", "status_planned"),
    row("canceled", "status_canceled", { parentTaskId: "given-up" }),
    row("emptied", "status_planned"),
    row("deleted", "status_planned", { parentTaskId: "emptied", deletedAt: 1 }),
    row("alone", "status_planned", { priority: "high" }),
  ];
  const shown = (options: Omit<Parameters<typeof queryTasks>[0], "tasks">) => {
    const result = queryTasks({ tasks, ...options });
    const ids = result.groups.flatMap((group) => group.tasks.map(({ id }) => id)).toSorted();
    expect(result.totalCount).toBe(ids.length);
    return ids;
  };
  const hasSubTasks = true;
  expect(shown({ filters: { hasSubTasks } })).toEqual(["finished", "given-up", "middle", "root"]);
  expect(shown({ filters: { hasSubTasks }, list: { subTasks: "hidden" } })).toEqual([
    "finished",
    "given-up",
    "root",
  ]);
  expect(shown({ filters: { hasSubTasks, priorities: ["high"] } })).toEqual(["finished", "root"]);
  // Its only sub-task is Done, which this Status filter leaves out.
  expect(shown({ filters: { hasSubTasks, statusIds: ["status_in_review"] } })).toEqual([
    "finished",
  ]);
  const counts = queryTasks({ tasks, filters: { hasSubTasks } }).statusCounts;
  expect(counts.get("status_in_review")).toBe(1);
  expect(counts.has("status_accepted")).toBe(false);
});

it("shows nothing instead of everything when what a View filters by is gone", () => {
  const tasks = [row("a", "status_planned")];
  const labels = { any: ["deleted"], all: [], none: [] };
  const labelIndex = buildTaskLabelIndex([]);
  expect(queryTasks({ tasks, labelIndex, filters: { labels } }).totalCount).toBe(0);
  expect(
    queryTasks({ tasks, labelIndex, filters: { labels: { any: [], all: [], none: ["deleted"] } } })
      .totalCount,
  ).toBe(1);
  expect(
    queryTasks({
      tasks,
      statuses: DEFAULT_TASK_STATUSES.filter(({ category }) => category !== "backlog"),
      filters: { categories: ["backlog"] },
    }).totalCount,
  ).toBe(0);
});

it("compares Views by what they show, not by the order the filters were picked in", () => {
  const view = (statusIds: readonly string[] | undefined) => ({
    ...ALL_TASKS_VIEW.definition,
    filters: { statusIds },
  });
  expect(sameTaskViewDefinition(view(["a", "b"]), view(["b", "a"]))).toBe(true);
  expect(sameTaskViewDefinition(view([]), ALL_TASKS_VIEW.definition)).toBe(true);
  expect(sameTaskViewDefinition(view(["a"]), ALL_TASKS_VIEW.definition)).toBe(false);
});

it("keeps the sub-task filter of a saved View and counts it as a filter", async () => {
  const { mutate, views } = await openWorkspace();
  const filtered = { ...definition, filters: { hasSubTasks: true as const } };
  await mutate("ada", "taskViews.create", {
    id: "parents",
    name: "Parents",
    visibility: "workspace",
    definition: filtered,
    sortKey: "V",
  });
  expect(await views("bea")).toMatchObject([{ definition: { filters: { hasSubTasks: true } } }]);
  expect(sameTaskViewDefinition(filtered, definition)).toBe(false);
  expect(hasActiveTaskFilters(filtered.filters)).toBe(true);
  expect(hasActiveTaskFilters({ statusIds: [], labels: { any: [], all: [], none: [] } })).toBe(
    false,
  );
});
