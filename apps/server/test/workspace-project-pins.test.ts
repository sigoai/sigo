import { createWorkspaceHttpClient } from "@sigo/workspaces/client";
import { PROJECT_PINS_PATH } from "@sigo/workspaces/contract";
import { expect, it } from "vitest";

import { createTestAccount } from "./accounts.ts";
import { startService } from "./service.ts";
import { createWorkspace, headers } from "./workspace-members-helpers.ts";
import { createControllableMiniflareNetwork } from "./workspace-sync-test-network.ts";
import { addWorkspaceMember } from "./workspaces.ts";

it("returns only the authenticated person's active Projects across Workspaces", async () => {
  const service = await startService();
  try {
    const db = await service.d1();
    const owner = await createTestAccount(db, { name: "Ada" });
    const member = await createTestAccount(db, { name: "Mei" });
    const workspace = await createWorkspace(service, owner);
    const id = String(workspace.id);
    await addWorkspaceMember(db, id, member);
    const { fetch } = createControllableMiniflareNetwork(service);
    const asAccount = (token: string) =>
      createWorkspaceHttpClient({
        workspaceId: id,
        getToken: () => token,
        serviceOrigin: service.origin.origin,
        fetch,
      });
    const ownerSync = asAccount(owner.sessionToken);
    const memberSync = asAccount(member.sessionToken);
    const projectId = crypto.randomUUID();
    const created = await ownerSync.mutate({
      type: "projects.create",
      mutationId: crypto.randomUUID(),
      payload: { id: projectId, name: "Payments" },
    });
    const pinned = await memberSync.mutate({
      type: "projects.setPinned",
      mutationId: crypto.randomUUID(),
      payload: { projectId, pinned: true },
    });
    const pinId = pinned.changes[0]?.entityId;
    if (!pinId) throw new Error("Missing private pin ID.");
    const read = async (token: string): Promise<unknown> => {
      const response = await service.fetch(PROJECT_PINS_PATH, { headers: headers(token) });
      expect(response.status).toBe(200);
      return response.json();
    };
    expect((await service.fetch(PROJECT_PINS_PATH)).status).toBe(401);
    expect(await read(owner.sessionToken)).toEqual([]);
    const sidebar = await read(member.sessionToken);
    expect(sidebar).toMatchObject([
      { workspaceId: id, projects: [{ id: projectId, name: "Payments" }] },
    ]);
    expect(JSON.stringify(sidebar)).not.toContain(pinId);
    const snapshot = await ownerSync.pull({ sinceSeq: 0 });
    expect(JSON.stringify(snapshot)).not.toContain(pinId);
    await memberSync.mutate({
      type: "projects.setPinned",
      mutationId: crypto.randomUUID(),
      payload: { projectId, pinned: false },
    });
    expect(await read(member.sessionToken)).toEqual([]);
    const delta = await ownerSync.pull({ sinceSeq: created.seq });
    expect(delta).toMatchObject({
      mode: "delta",
      changes: [
        { seq: created.seq + 1, collection: "withheld", entityId: "withheld", payload: null },
        { seq: created.seq + 2, collection: "withheld", entityId: "withheld", payload: null },
      ],
    });
    expect(JSON.stringify(delta)).not.toContain(pinId);
  } finally {
    await service.dispose();
  }
});
