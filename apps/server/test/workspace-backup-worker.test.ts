import {
  COLLAB_CONTRACT_HEADER,
  COLLAB_CONTRACT_VERSION,
  collabRoomSyncPath,
  formatTaskDescriptionRoomId,
  markdownToYjsState,
} from "@sigo/collab/schema";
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
    await service.scheduled();
    expect(await points()).toHaveLength(4);
    const status = z
      .object({ pointId: z.uuid() })
      .parse(await (await bucket.get(prefix + "status"))?.json());
    const manifest = z
      .object({ payload: z.string() })
      .parse(await (await bucket.get(prefix + status.pointId + "/manifest"))?.json());
    expect(JSON.parse(manifest.payload)).toMatchObject({ rooms: [{ roomId, tailSeq: 1 }] });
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
