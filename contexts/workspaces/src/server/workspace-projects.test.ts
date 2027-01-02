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

it.each([owner, lead])(
  "checks $role authority against the stored Project before every write",
  async (manager) => {
    const store = openNodeSqliteStore(":memory:");
    const member = { accountId: "member", role: "member", name: "Drew" } as const;
    const members = [owner, lead, member];
    const kernel = new WorkspaceStoreKernel({
      verifyOutgoing: true,
      store,
      modules: [createProjectsWorkspaceModule()],
    });
    let mutation = 0;
    const write = (accountId: string, type: string, patch: object) =>
      kernel.executeMutation({
        accountId,
        mutationId: String(++mutation),
        type,
        payload: { id: projectId, ...patch },
      });
    try {
      await kernel.applyRosterSnapshot({ ...roster, members });
      const created = await write(owner.accountId, "projects.create", {
        name: "Payments",
        leadAccountId: lead.accountId,
      });
      for (const fields of [
        { status: "completed" },
        { status: "paused" },
        { status: "canceled" },
        { leadAccountId: null },
      ]) {
        await expect(
          write(manager.accountId, "projects.create", {
            id: crypto.randomUUID(),
            name: "Hidden",
            ...fields,
            via: "Codex",
          }),
        ).rejects.toMatchObject({ code: "FORBIDDEN" });
      }
      await expect(
        write(manager.accountId, "projects.update", { via: "Codex" }),
      ).rejects.toMatchObject({ code: "INVALID_MUTATION" });
      for (const via of ["", "  ", "two\nlines", "x".repeat(101)]) {
        await expect(
          write(manager.accountId, "projects.update", { name: "Invalid", via }),
        ).rejects.toMatchObject({ code: "INVALID_MUTATION" });
      }
      await expect(
        write(manager.accountId, "projects.update", { status: "backlog" }),
      ).rejects.toMatchObject({ code: "INVALID_MUTATION" });
      await expect(
        write(manager.accountId, "projects.create", {
          id: crypto.randomUUID(),
          name: "Invalid",
          status: "backlog",
        }),
      ).rejects.toMatchObject({ code: "INVALID_MUTATION" });
      let sinceSeq = created.seq;
      for (const [type, patch] of [
        ["projects.update", { status: "completed" }],
        ["projects.update", { status: "planned" }],
        ["projects.update", { status: "paused" }],
        ["projects.update", { status: "in_progress" }],
        ["projects.update", { status: "canceled" }],
        ["projects.update", { status: "in_progress" }],
        ["projects.delete", {}],
        ["projects.restore", {}],
        [
          "projects.update",
          { leadAccountId: member.accountId, status: "completed", name: "Taken" },
        ],
      ] as const) {
        await expect(write(member.accountId, type, patch)).rejects.toMatchObject({
          code: "FORBIDDEN",
        });
        await expect(
          write(manager.accountId, type, { ...patch, via: "Codex" }),
        ).rejects.toMatchObject({ code: "FORBIDDEN" });
        for (const { accountId } of members) {
          expect(await kernel.pull({ accountId, sinceSeq })).toMatchObject({
            mode: "delta",
            changes: [],
          });
        }
        const result = await write(manager.accountId, type, patch);
        expect(result.result).toMatchObject({ project: patch });
        expect(result.changes).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ collection: "projects" }),
            expect.objectContaining({ collection: "project_events" }),
          ]),
        );
        sinceSeq = result.seq;
      }
      await expect(
        write(lead.accountId, "projects.update", { leadAccountId: null }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(
        write(lead.accountId, "projects.update", { status: "paused" }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(
        write(member.accountId, "projects.update", { status: "paused" }),
      ).resolves.toMatchObject({ result: { project: { status: "paused" } } });
      await expect(
        write(member.accountId, "projects.update", { leadAccountId: null }),
      ).resolves.toMatchObject({ result: { project: { leadAccountId: null } } });
      await expect(
        write(lead.accountId, "projects.update", { name: "Renamed", via: "Codex" }),
      ).resolves.toMatchObject({ result: { project: { name: "Renamed" } } });
    } finally {
      store.close();
    }
  },
);

it("syncs Project property history exactly once per mutation", async () => {
  const store = openNodeSqliteStore(":memory:");
  try {
    let now = 100;
    const kernel = new WorkspaceStoreKernel({
      verifyOutgoing: true,
      store,
      modules: [createProjectsWorkspaceModule()],
      now: () => now,
    });
    await kernel.applyRosterSnapshot({
      ...roster,
      members: [owner, lead, { accountId: "guest", role: "guest" }],
    });
    const createInput = {
      accountId: owner.accountId,
      mutationId: "create",
      type: "projects.create",
      payload: {
        id: projectId,
        name: "Payments",
        summary: "Pay by card",
        status: "planned",
        color: "tile-3",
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
        status: "planned",
        color: "tile-3",
        createdBy: owner.accountId,
        startedAt: null,
        closedAt: null,
      },
    });
    expect(
      created.changes.filter(({ collection }) => collection === "project_events"),
    ).toHaveLength(6);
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
        summary: "Pay by bank transfer",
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
      { kind: "status", fromValue: "planned", toValue: "in_progress" },
      {
        kind: "lead",
        fromValue: lead.accountId,
        toValue: null,
        details: { kind: "lead", fromName: "Leen", toName: null },
      },
      { kind: "target_date", fromValue: "2027-01-15", toValue: null },
      { kind: "name", fromValue: "Payments", toValue: "Payments v2" },
      { kind: "goal", fromValue: "Pay by card", toValue: "Pay by bank transfer" },
    ]);
    for (const change of changes) {
      expect(change).toMatchObject({
        op: "upsert",
        payload: { id: change.entityId, projectId, actorAccountId: "owner", actorName: "Mei" },
      });
    }
    const snapshot = await kernel.pull({ accountId: owner.accountId, sinceSeq: 0 });
    expect(projectEvents(snapshot)).toHaveLength(11);
    for (const accountId of ["owner", "lead", "guest"]) {
      const snapshot = await kernel.pull({ accountId, sinceSeq: 0 });
      expect(projectEvents(snapshot)).toEqual(
        projectEvents(await kernel.pull({ accountId: owner.accountId, sinceSeq: 0 })),
      );
      expect(projectEvents(snapshot)?.[0]).toMatchObject({
        kind: "goal",
        fromValue: "Pay by card",
        toValue: "Pay by bank transfer",
        actorName: "Mei",
        createdAt: 200,
      });
    }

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
        verifyOutgoing: true,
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
        members: [
          owner,
          { accountId: "next", role: "member", name: "Next" },
          ...(action === "removed" ? [] : [{ ...lead, role: "guest" as const }]),
        ],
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
              fromValue: lead.accountId,
              toValue: null,
              details: { kind: "lead", fromName: "Leen", toName: null, reason: action },
            },
          },
        ],
      });
      const snapshot = await kernel.pull({ accountId: owner.accountId, sinceSeq: 0 });
      expect(projectEvents(snapshot)?.[0]).toMatchObject({
        kind: "lead",
        fromValue: lead.accountId,
        details: { kind: "lead", fromName: "Leen", reason: action },
      });
      const assign = (accountId: string) =>
        kernel.executeMutation({
          accountId,
          mutationId: accountId + "-assign",
          type: "projects.update",
          payload: { id: projectId, leadAccountId: "next" },
        });
      await expect(assign("next")).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(assign(owner.accountId)).resolves.toMatchObject({
        result: { project: { leadAccountId: "next" } },
      });
    } finally {
      store.close();
    }
  },
);

it("syncs a Project tombstone, rejects edits, and restores it once for the lead or Owner", async () => {
  const store = openNodeSqliteStore(":memory:");
  try {
    let now = 100;
    const member = { accountId: "member", role: "member", name: "Drew" } as const;
    const guest = { accountId: "guest", role: "guest", name: "Alex" } as const;
    const kernel = new WorkspaceStoreKernel({
      verifyOutgoing: true,
      store,
      modules: [createProjectsWorkspaceModule()],
      now: () => now,
      changeLogRetentionMs: 90 * 24 * 60 * 60 * 1000,
    });
    await kernel.applyRosterSnapshot({ ...roster, members: [owner, lead, member, guest] });
    const mutate = (accountId: string, mutationId: string, type: string) =>
      kernel.executeMutation({ accountId, mutationId, type, payload: { id: projectId } });
    await kernel.executeMutation({
      accountId: owner.accountId,
      mutationId: "create",
      type: "projects.create",
      payload: { id: projectId, name: "Payments", leadAccountId: lead.accountId },
    });

    await expect(
      kernel.executeMutation({
        accountId: guest.accountId,
        mutationId: "guest-create",
        type: "projects.create",
        payload: { id: crypto.randomUUID(), name: "New Project" },
      }),
    ).rejects.toMatchObject({ code: "GUEST_READ_ONLY" });
    await expect(
      kernel.executeMutation({
        accountId: guest.accountId,
        mutationId: "guest-update",
        type: "projects.update",
        payload: { id: projectId, name: "Changed by Guest" },
      }),
    ).rejects.toMatchObject({ code: "GUEST_READ_ONLY" });
    await expect(mutate(guest.accountId, "guest-delete", "projects.delete")).rejects.toMatchObject({
      code: "GUEST_READ_ONLY",
    });
    now = 200;
    const deletion = await mutate(lead.accountId, "delete", "projects.delete");
    expect(deletion.changes).toMatchObject([
      {
        collection: "projects",
        op: "upsert",
        payload: { id: projectId, deletedAt: 200, deletedByName: "Leen" },
      },
      { collection: "project_events", op: "upsert", payload: { projectId, kind: "deleted" } },
    ]);
    expect(await mutate(lead.accountId, "delete", "projects.delete")).toMatchObject({
      deduplicated: true,
      seq: deletion.seq,
    });
    expect(await kernel.pull({ accountId: guest.accountId, sinceSeq: 0 })).toMatchObject({
      mode: "snapshot",
      collections: expect.arrayContaining([
        {
          collection: "projects",
          items: [expect.objectContaining({ id: projectId, deletedAt: 200 })],
        },
      ]),
    });
    await expect(
      kernel.executeMutation({
        accountId: owner.accountId,
        mutationId: "edit-deleted",
        type: "projects.update",
        payload: { id: projectId, name: "Unwanted rename" },
      }),
    ).rejects.toMatchObject({ code: "CONFLICT", message: "Payments was deleted by Leen." });

    await expect(
      mutate(member.accountId, "member-restore", "projects.restore"),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(
      mutate(guest.accountId, "guest-restore", "projects.restore"),
    ).rejects.toMatchObject({
      code: "GUEST_READ_ONLY",
    });
    now = 200 + 30 * 24 * 60 * 60 * 1000 - 1;
    const restoration = await mutate(owner.accountId, "restore", "projects.restore");
    expect(restoration.changes).toMatchObject([
      {
        collection: "projects",
        op: "upsert",
        payload: { id: projectId, deletedAt: null, deletedBy: null, deletedByName: null },
      },
      { collection: "project_events", op: "upsert", payload: { projectId, kind: "restored" } },
    ]);
    expect(await mutate(owner.accountId, "restore", "projects.restore")).toMatchObject({
      deduplicated: true,
      seq: restoration.seq,
    });
    await mutate(owner.accountId, "second-delete", "projects.delete");
    await expect(
      mutate(lead.accountId, "restore-as-lead", "projects.restore"),
    ).resolves.toMatchObject({
      result: { project: { id: projectId, deletedAt: null } },
    });

    const expired = await mutate(lead.accountId, "third-delete", "projects.delete");
    now += 30 * 24 * 60 * 60 * 1000;
    await expect(
      mutate(owner.accountId, "expired-restore", "projects.restore"),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: "Project restore window has expired.",
    });
    await kernel.onAlarm();
    const delta = await kernel.pull({ accountId: owner.accountId, sinceSeq: expired.seq });
    expect(delta).toMatchObject({
      mode: "delta",
      changes: expect.arrayContaining([
        expect.objectContaining({ collection: "projects", entityId: projectId, op: "delete" }),
        expect.objectContaining({ collection: "project_events", op: "delete" }),
      ]),
    });
    expect(projectEvents(await kernel.pull({ accountId: owner.accountId, sinceSeq: 0 }))).toEqual(
      [],
    );
  } finally {
    store.close();
  }
});

it("rejects a removed Project field on creation", async () => {
  const store = openNodeSqliteStore(":memory:");
  try {
    const kernel = new WorkspaceStoreKernel({
      verifyOutgoing: true,
      store,
      modules: [createProjectsWorkspaceModule()],
    });
    await kernel.applyRosterSnapshot({ ...roster, members: [owner] });
    await expect(
      kernel.executeMutation({
        accountId: owner.accountId,
        mutationId: "removed-field",
        type: "projects.create",
        payload: {
          id: projectId,
          name: "Payments",
          briefMarkdown: "Notes",
        },
      }),
    ).rejects.toMatchObject({
      code: "INVALID_MUTATION",
      message: "Invalid Project fields.",
    });
  } finally {
    store.close();
  }
});
