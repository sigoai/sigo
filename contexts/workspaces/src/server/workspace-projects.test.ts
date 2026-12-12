import { openNodeSqliteStore } from "@sigo/sqlite-store";
import { expect, it } from "vitest";

import { createProjectsWorkspaceModule, WorkspaceStoreKernel } from "../server.ts";

const projectId = "660a1cdc-c11b-4c1f-98ac-ba8c680e45f9";
const owner = { accountId: "owner", role: "owner", name: "Mei" } as const;
const lead = { accountId: "lead", role: "member", name: "Leen" } as const;
const roster = { workspaceId: "ws-1", workspaceKey: "PAY", rosterVersion: 1, deletedAt: null };

function projectEvents(output: Awaited<ReturnType<WorkspaceStoreKernel["pull"]>>) {
  if (output.mode !== "snapshot") throw new Error("Expected a full Workspace snapshot.");
  return output.collections.find(({ collection }) => collection === "project_events")?.items;
}

it("syncs Project property history exactly once per mutation", async () => {
  const store = openNodeSqliteStore(":memory:");
  try {
    let now = 100;
    const kernel = new WorkspaceStoreKernel({
      store,
      modules: [createProjectsWorkspaceModule()],
      now: () => now,
    });
    await kernel.applyRosterSnapshot({ ...roster, members: [owner, lead] });
    const createInput = {
      accountId: owner.accountId,
      mutationId: "create",
      type: "projects.create",
      payload: {
        id: projectId,
        name: "Payments",
        status: "backlog",
        color: "tile-3",
        briefMarkdown: "# Reconcile payments",
        leadAccountId: lead.accountId,
        targetDate: "2027-01-15",
        repositories: ["git@github.com:acme/pay.git"],
      },
    };
    const created = await kernel.executeMutation(createInput);
    expect(created.result).toMatchObject({
      project: {
        id: projectId,
        shortId: "660a1cdcc11b",
        status: "backlog",
        color: "tile-3",
        createdBy: owner.accountId,
        briefMarkdown: "# Reconcile payments",
        startedAt: null,
        closedAt: null,
      },
    });
    expect(
      created.changes.filter(({ collection }) => collection === "project_events"),
    ).toHaveLength(5);
    expect(await kernel.executeMutation(createInput)).toMatchObject({
      deduplicated: true,
      result: created.result,
      seq: created.seq,
    });

    now = 200;
    const updateInput = {
      accountId: owner.accountId,
      mutationId: "update",
      type: "projects.update",
      payload: {
        id: projectId,
        name: "Payments v2",
        status: "in_progress",
        leadAccountId: null,
        targetDate: null,
        repositories: ["https://github.com/acme/pay.git"],
      },
    };
    const updated = await kernel.executeMutation(updateInput);
    expect(updated.result).toMatchObject({ project: { startedAt: 200, closedAt: null } });
    expect(await kernel.executeMutation(updateInput)).toMatchObject({
      deduplicated: true,
      seq: updated.seq,
    });
    const delta = await kernel.pull({ accountId: owner.accountId, sinceSeq: created.seq });
    if (delta.mode !== "delta") throw new Error("Expected Project deltas.");
    const changes = delta.changes.filter(({ collection }) => collection === "project_events");
    expect(changes.map(({ payload }) => payload)).toMatchObject([
      { kind: "status", fromValue: "backlog", toValue: "in_progress" },
      { kind: "lead", fromValue: lead.accountId, toValue: null },
      { kind: "target_date", fromValue: "2027-01-15", toValue: null },
      { kind: "name", fromValue: "Payments", toValue: "Payments v2" },
    ]);
    for (const change of changes) {
      expect(change).toMatchObject({
        op: "upsert",
        payload: { id: change.entityId, projectId, actorAccountId: "owner", actorName: "Mei" },
      });
    }
    const snapshot = await kernel.pull({ accountId: owner.accountId, sinceSeq: 0 });
    expect(projectEvents(snapshot)).toHaveLength(9);

    now = 300;
    const closed = await kernel.executeMutation({
      ...updateInput,
      mutationId: "close",
      payload: { id: projectId, status: "completed" },
    });
    expect(closed.result).toMatchObject({ project: { startedAt: 200, closedAt: 300 } });
    now = 400;
    const reopened = await kernel.executeMutation({
      ...updateInput,
      mutationId: "reopen",
      payload: { id: projectId, status: "planned" },
    });
    expect(reopened.result).toMatchObject({ project: { startedAt: 200, closedAt: null } });
  } finally {
    store.close();
  }
});

it.each(["removed", "demoted"])(
  "clears a %s Project lead with a synced system event",
  async (action) => {
    const store = openNodeSqliteStore(":memory:");
    try {
      const kernel = new WorkspaceStoreKernel({
        store,
        modules: [createProjectsWorkspaceModule()],
      });
      await kernel.applyRosterSnapshot({ ...roster, members: [owner, lead] });
      const created = await kernel.executeMutation({
        accountId: owner.accountId,
        mutationId: "create",
        type: "projects.create",
        payload: { id: projectId, name: "Payments", leadAccountId: lead.accountId },
      });
      await kernel.applyRosterSnapshot({
        ...roster,
        rosterVersion: 2,
        members: action === "removed" ? [owner] : [owner, { ...lead, role: "guest" }],
      });
      const delta = await kernel.pull({ accountId: owner.accountId, sinceSeq: created.seq });
      expect(delta).toMatchObject({
        mode: "delta",
        changes: [
          { collection: "projects", payload: { id: projectId, leadAccountId: null } },
          {
            collection: "project_events",
            actorAccountId: null,
            payload: {
              projectId,
              kind: "lead",
              actorAccountId: null,
              actorName: null,
              fromValue: "Leen",
              toValue: null,
            },
          },
        ],
      });
    } finally {
      store.close();
    }
  },
);
