import {
  COLLAB_CONTRACT_HEADER,
  COLLAB_CONTRACT_VERSION,
  collabRoomSyncPath,
  formatTaskDescriptionRoomId,
  markdownToYjsState,
} from "@sigo/collab/schema";
import { DEFAULT_TASK_VIEW_DEFINITION } from "@sigo/tasks/contract";
import {
  workspaceSyncRpcBasePath,
  WORKSPACE_SYNC_CONTRACT_HEADER,
  WORKSPACE_SYNC_CONTRACT_VERSION,
} from "@sigo/workspaces/contract";
import { expect, it } from "vitest";
import { z } from "zod";

import { createTestAccount } from "./accounts.ts";
import { grantRpc } from "./grant-fixtures.ts";
import { startService } from "./service.ts";
import { createWorkspace } from "./workspace-members-helpers.ts";
import { addWorkspaceMember } from "./workspaces.ts";

it("establishes an independent baseline before admission and refreshes an idle Workspace", async () => {
  const svc = await startService({ workspaceBackups: true });
  try {
    const db = await svc.d1();
    const owner = await createTestAccount(db);
    const id = String((await createWorkspace(svc, owner)).id);
    expect(
      await grantRpc(db, id, "recovery", { subject: JSON.stringify({ type: "status" }) }),
    ).toContain('"phase":"open"');
    const bucket = await svc.miniflare.getR2Bucket("POINTS", "workspace-backups");
    const prefix = "v1/local/" + id + "/";
    const points = async () =>
      (await bucket.list({ prefix })).objects.filter((o) => o.key.endsWith("/manifest"));
    expect(await points()).toHaveLength(1);
    const service = await svc.miniflare.getWorker("workspace-backups");
    await service.scheduled();
    expect(await points()).toHaveLength(2);
    const readiness = await svc.miniflare.getR2Bucket("READINESS", "workspace-backups");
    expect(await (await readiness.get("coverage.json"))?.json()).toMatchObject({
      ready: true,
      environment: "local",
    });
    const headers = {
      Authorization: "Bearer " + owner.sessionToken,
      "Content-Type": "application/json",
      "x-sigo-recovery-generation": "1",
      [WORKSPACE_SYNC_CONTRACT_HEADER]: String(WORKSPACE_SYNC_CONTRACT_VERSION),
    };
    const task = await svc.fetch(workspaceSyncRpcBasePath(id) + "/mutate", {
      method: "POST",
      headers,
      body: JSON.stringify({
        json: {
          recoveryGeneration: 1,
          mutationId: "first",
          type: "tasks.create",
          payload: { id: "first", title: "First" },
        },
      }),
    });
    expect(task.status).toBe(200);
    await service.scheduled();
    const roomId = formatTaskDescriptionRoomId("first");
    const edit = await svc.fetch(collabRoomSyncPath(id, roomId), {
      method: "POST",
      headers: { ...headers, [COLLAB_CONTRACT_HEADER]: String(COLLAB_CONTRACT_VERSION) },
      body: JSON.stringify({
        generation: 1,
        update: Buffer.from(markdownToYjsState("Edited")).toString("base64"),
      }),
    });
    expect(edit.status).toBe(200);
    // A committed Task edit clears the prepared value in the same transaction as the update.
    const replacement = await svc.fetch(workspaceSyncRpcBasePath(id) + "/mutate", {
      method: "POST",
      headers,
      body: JSON.stringify({
        json: {
          recoveryGeneration: 1,
          mutationId: "edit-first",
          type: "tasks.update",
          payload: {
            id: "first",
            expectedDescriptionMarkdown: "Edited",
            descriptionMarkdown: "Committed",
          },
        },
      }),
    });
    expect(replacement.status).toBe(200);
    await service.scheduled();
    expect(await (await readiness.get("coverage.json"))?.json()).toMatchObject({ ready: true });
    expect(await points()).toHaveLength(4);
    const status = z
      .object({ pointId: z.uuid() })
      .parse(await (await bucket.get(prefix + "status"))?.json());
    const manifest = z
      .object({ payload: z.string() })
      .parse(await (await bucket.get(prefix + status.pointId + "/manifest"))?.json());
    expect(JSON.parse(manifest.payload)).toMatchObject({
      registry: { address: "pay" },
      rooms: [{ roomId, tailSeq: 2 }],
    });
    await bucket.put(
      "v1/local/missing/status",
      JSON.stringify({ pointId: crypto.randomUUID(), capturedAt: Date.now() - 910000, cursor: "" }),
    );
    await service.scheduled();
    expect(await (await readiness.get("coverage.json"))?.json()).toMatchObject({ ready: false });
    expect((await bucket.list({ prefix: "v1/local/missing/incidents/" })).objects).toHaveLength(1);
    const rebuilt = await service.fetch("https://fixture.test/rebuild", {
      method: "POST",
      body: JSON.stringify({ id, pointId: status.pointId }),
    });
    expect(rebuilt.status).toBe(200);
    expect(await rebuilt.json()).toMatchObject({ tasks: 1, rooms: 1, recoveryGeneration: 2 });
  } finally {
    await svc.dispose();
  }
});

it("seals confirmed purges, verifies both archives and retries late writes without crossing scopes", async () => {
  const svc = await startService({ workspaceBackups: true });
  try {
    const db = await svc.d1();
    const owner = await createTestAccount(db);
    const id = String((await createWorkspace(svc, owner)).id);
    const prefix = "v1/local/" + id + "/";
    const worker = await svc.miniflare.getWorker("workspace-backups");
    const points = await svc.miniflare.getR2Bucket("POINTS", "workspace-backups");
    const files = await svc.miniflare.getR2Bucket("FILES", "workspace-backups");
    await worker.scheduled();
    expect(await points.head(prefix + "status")).toBeTruthy();
    const command = { operationId: crypto.randomUUID(), bindingId: id, recoveryGeneration: 1 };
    const call = (type: string) =>
      grantRpc(db, id, "recovery", {
        subject: JSON.stringify({ ...command, type, expiresAt: Date.now() + 60000 }),
      });
    await call("freeze");
    await call("freeze");
    expect(await call("candidate")).toContain("~");
    await files.put(prefix + "bytes/test", "private");
    await files.put("v1/local/" + id + "2/bytes/test", "control");
    const response = await svc.fetch("/api/auth/delete-user", {
      method: "POST",
      headers: {
        Origin: "https://web.test",
        Authorization: "Bearer " + owner.sessionToken,
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    expect(response.status).toBe(200);
    expect(await call("candidate")).toBe("null");
    expect(await call("switch")).toBe("null");
    expect(await call("freeze")).toBe("null");
    await db
      .prepare("INSERT INTO workspace_cleanup_deliveries(id,workspace_id) VALUES('delayed',?)")
      .bind(id)
      .run();
    await worker.scheduled();
    expect(await (await points.get("erasure/v1/local/" + id))?.json()).toMatchObject({
      state: "pending",
    });
    const readiness = await svc.miniflare.getR2Bucket("READINESS", "workspace-backups");
    expect(await (await readiness.get("coverage.json"))?.json()).toMatchObject({ ready: false });
    await (await svc.miniflare.getWorker()).scheduled({ cron: "*/5 * * * *" });
    expect(await files.head("sealed/v1/local/" + id)).toBeTruthy();
    expect((await points.list({ prefix })).objects).toHaveLength(0);
    expect((await files.list({ prefix })).objects).toHaveLength(0);
    await files.put(prefix + "bytes/late", "late");
    await worker.scheduled();
    expect((await files.list({ prefix })).objects).toHaveLength(0);
    expect(await (await files.get("v1/local/" + id + "2/bytes/test"))?.text()).toBe("control");
    expect(await (await points.get("erasure/v1/local/" + id))?.json()).toMatchObject({
      state: "verified",
    });
  } finally {
    await svc.dispose();
  }
});

it("replaces affected recovery slices after Account deletion and verifies the surviving roster", async () => {
  const svc = await startService({ workspaceBackups: true });
  try {
    const db = await svc.d1();
    const owner = await createTestAccount(db);
    const member = await createTestAccount(db);
    const id = String((await createWorkspace(svc, owner)).id);
    await addWorkspaceMember(db, id, member, { role: "guest" });
    const headers = {
      Origin: "https://web.test",
      Authorization: "Bearer " + owner.sessionToken,
      "Content-Type": "application/json",
    };
    expect(
      (
        await svc.fetch("/v1/workspaces/" + id + "/members/" + member.accountId + "/role", {
          method: "PUT",
          headers,
          body: JSON.stringify({ role: "member" }),
        })
      ).status,
    ).toBe(200);
    const projectId = crypto.randomUUID();
    const mutate = async (token: string, type: string, payload: object) => {
      const response = await svc.fetch(workspaceSyncRpcBasePath(id) + "/mutate", {
        method: "POST",
        headers: {
          ...headers,
          Authorization: "Bearer " + token,
          "x-sigo-recovery-generation": "1",
          [WORKSPACE_SYNC_CONTRACT_HEADER]: String(WORKSPACE_SYNC_CONTRACT_VERSION),
        },
        body: JSON.stringify({
          json: { recoveryGeneration: 1, mutationId: crypto.randomUUID(), type, payload },
        }),
      });
      expect(response.status).toBe(200);
    };
    await mutate(owner.sessionToken, "projects.create", { id: projectId, name: "Shared" });
    for (const account of [owner, member]) {
      await mutate(account.sessionToken, "projects.setPinned", { projectId, pinned: true });
    }
    for (const visibility of ["private", "workspace"]) {
      const name = visibility + "-canary";
      const result = await svc.fetch(workspaceSyncRpcBasePath(id) + "/mutate", {
        method: "POST",
        headers: {
          ...headers,
          Authorization: "Bearer " + member.sessionToken,
          "x-sigo-recovery-generation": "1",
          [WORKSPACE_SYNC_CONTRACT_HEADER]: String(WORKSPACE_SYNC_CONTRACT_VERSION),
        },
        body: JSON.stringify({
          json: {
            recoveryGeneration: 1,
            mutationId: crypto.randomUUID(),
            type: "taskViews.create",
            payload: {
              id: name,
              name,
              visibility,
              definition: DEFAULT_TASK_VIEW_DEFINITION,
              sortKey: "V",
            },
          },
        }),
      });
      expect(result.status).toBe(200);
    }
    const worker = await svc.miniflare.getWorker("workspace-backups");
    const points = await svc.miniflare.getR2Bucket("POINTS", "workspace-backups");
    const prefix = "v1/local/" + id + "/";
    const latest = async () => {
      const status = z
        .object({ pointId: z.uuid() })
        .parse(await (await points.get(prefix + "status"))?.json());
      const key = prefix + status.pointId + "/manifest";
      return {
        key,
        payload: z.object({ payload: z.string() }).parse(await (await points.get(key))?.json())
          .payload,
      };
    };
    await worker.scheduled();
    const contents = async () => {
      const pages = await points.list({ prefix: prefix + "pages/" });
      return (
        await Promise.all(pages.objects.map(async (page) => (await points.get(page.key))?.text()))
      ).join("");
    };
    const old = await latest();
    expect(await contents()).toContain("private-canary");
    expect(old.payload).toContain(member.accountId);
    const pins = async () => {
      const capture = z
        .object({ pointId: z.uuid() })
        .parse(JSON.parse(await grantRpc(db, id, "capture")));
      return JSON.parse(
        await grantRpc(db, id, "slice", {
          subject: JSON.stringify({ pointId: capture.pointId, table: "project_pins" }),
        }),
      ) as unknown;
    };
    expect(await pins()).toHaveLength(2);
    expect(
      (
        await svc.fetch("/api/auth/delete-user", {
          method: "POST",
          headers: { ...headers, Authorization: "Bearer " + member.sessionToken },
          body: "{}",
        })
      ).status,
    ).toBe(200);
    await worker.scheduled();
    const current = await latest();
    expect(await contents()).not.toContain("private-canary");
    expect(await contents()).toContain("workspace-canary");
    expect(await pins()).toMatchObject([{ account_id: owner.accountId, project_id: projectId }]);
    expect(current.payload).toContain(owner.accountId);
    expect(current.payload).not.toContain(member.accountId);
    expect(Boolean(await points.head(old.key))).toBe(false);
    const prior = z.object({ capturedAt: z.number() }).parse(JSON.parse(old.payload));
    const history = await points.list({ prefix: prefix + "history/" + prior.capturedAt + "/" });
    expect(history.objects).toHaveLength(1);
    const replacement = history.objects[0]?.key.split("/").at(-1);
    const rewritten = await points.get(prefix + replacement + "/manifest");
    const payload = z.object({ payload: z.string() }).parse(await rewritten?.json()).payload;
    expect(payload).not.toContain(member.accountId);
    expect(JSON.parse(payload)).toMatchObject({
      capturedAt: prior.capturedAt,
      tables: expect.arrayContaining([{ name: "project_pins", rows: 1 }]),
      grants: { owner: owner.accountId },
    });
    expect(await grantRpc(db, id, "current")).toBe("true");
  } finally {
    await svc.dispose();
  }
});

it("never disposes the live binding as a retired branch", async () => {
  const svc = await startService();
  try {
    const db = await svc.d1();
    const owner = await createTestAccount(db);
    const id = String((await createWorkspace(svc, owner)).id);
    await expect(grantRpc(db, id, "disposeBranch", { subject: id })).rejects.toThrow("not retired");
    expect(await grantRpc(db, id, "rooms")).toBe("[]");
  } finally {
    await svc.dispose();
  }
});
