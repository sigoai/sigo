import { readdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { listCollabRevisions, getCollabRevision, restoreCollabRevision } from "@sigo/collab/client";
import { formatDocumentBodyRoomId } from "@sigo/collab/schema";
import { DELETE_DOCUMENT_MUTATION, RESTORE_DOCUMENT_MUTATION } from "@sigo/documents/contract";
import { createWorkspaceHttpClient } from "@sigo/workspaces/client";
import { expect, it } from "vitest";
import { z } from "zod";

import { createTestAccount } from "./accounts.ts";
import { startService, type TestService } from "./service.ts";

function workerFetch(service: TestService): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    return service.fetch(url.pathname + url.search, {
      method: request.method,
      headers: Object.fromEntries(request.headers),
      ...(request.body && { body: await request.text() }),
    });
  };
}

it("merges detached edits, rejects conflicts and restores Document history across upgrade and trash", async () => {
  const persistRoot = mkdtempSync(join(tmpdir(), "sigo-document-room-"));
  const service = await startService({ persistRoot });
  try {
    const owner = await createTestAccount(await service.d1());
    const auth = {
      Authorization: `Bearer ${owner.sessionToken}`,
      "Content-Type": "application/json",
    };
    const created = await service.fetch("/v1/workspaces", {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ name: "Handbook", key: "HAN", address: "handbook", color: "tile-1" }),
    });
    expect(created.status).toBe(201);
    const workspace = z.object({ id: z.string() }).parse(await created.json());
    const sync = createWorkspaceHttpClient({
      serviceOrigin: service.origin.origin,
      workspaceId: workspace.id,
      getToken: () => owner.sessionToken,
      fetch: workerFetch(service),
    });
    const id = crypto.randomUUID();
    const mutation = await sync.mutate({
      type: "documents.create",
      mutationId: crypto.randomUUID(),
      payload: { id, title: "Field guide" },
    });
    expect(mutation.result).toMatchObject({ document: { id, title: "Field guide" } });
    const path = `/v1/workspaces/${workspace.id}/rooms/document-body%3A${id}/document`;
    const read = async () => {
      const response = await service.fetch(path, { headers: auth });
      expect(response.status).toBe(200);
      return z.object({ base: z.string(), markdown: z.string() }).parse(await response.json());
    };
    const save = (base: string, markdown: string) =>
      service.fetch(path, {
        method: "POST",
        headers: auth,
        body: JSON.stringify({ base, markdown, decisions: [] }),
      });
    expect((await save((await read()).base, "Alpha\n\nBeta")).status).toBe(200);
    const original = await read();
    // Simulate the persisted state of a Document with a body but no revision history yet.
    await service.restart(async () => {
      const root = join(persistRoot, "do");
      for (const name of readdirSync(root, { recursive: true, encoding: "utf8" })) {
        if (!name.endsWith(".sqlite")) continue;
        const db = new DatabaseSync(join(root, name));
        try {
          const hasTable = (table: string) =>
            db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
          if (hasTable("collab_meta"))
            db.exec("DELETE FROM collab_meta WHERE key='revision_start_processed'");
          if (hasTable("collab_revisions")) db.exec("DELETE FROM collab_revisions");
        } finally {
          db.close();
        }
      }
    });
    expect((await read()).markdown).toBe("Alpha\n\nBeta");
    const tampered = (original.base.startsWith("A") ? "B" : "A") + original.base.slice(1);
    expect((await save(tampered, "Unverified write")).status).toBe(400);
    expect((await save(original.base, "Live Alpha\n\nBeta")).status).toBe(200);
    expect((await save(original.base, "Alpha\n\nDraft Beta")).status).toBe(200);
    const conflict = await save(original.base, "Draft Alpha\n\nBeta");
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({
      kind: "conflict",
      conflicts: [{ mine: "Draft Alpha", theirs: "Live Alpha" }],
    });
    expect((await read()).markdown).toBe("Live Alpha\n\nDraft Beta");
    const api = {
      serviceOrigin: service.origin.origin,
      workspaceId: workspace.id,
      roomId: formatDocumentBodyRoomId(id),
      getToken: () => owner.sessionToken,
      fetch: workerFetch(service),
    };
    const { revisions } = await listCollabRevisions(api);
    expect(revisions.map((v) => v.cause)).toEqual(["edit", "edit", "start"]);
    const initial = revisions.at(-1);
    if (!initial) throw new Error("Missing starting version.");
    const revisionId = initial.id;
    const saved = await getCollabRevision({ ...api, revisionId });
    expect(saved.title).toBe("Field guide");
    expect(saved.body.content).toMatchObject([
      { content: [{ text: "Alpha" }] },
      { content: [{ text: "Beta" }] },
    ]);
    await sync.mutate({
      mutationId: crypto.randomUUID(),
      type: DELETE_DOCUMENT_MUTATION,
      payload: { id },
    });
    await expect(listCollabRevisions(api)).rejects.toMatchObject({ status: 404 });
    await expect(getCollabRevision({ ...api, revisionId })).rejects.toMatchObject({ status: 404 });
    await expect(restoreCollabRevision({ ...api, revisionId })).rejects.toMatchObject({
      status: 404,
    });
    await sync.mutate({
      mutationId: crypto.randomUUID(),
      type: RESTORE_DOCUMENT_MUTATION,
      payload: { id },
    });
    expect((await listCollabRevisions(api)).revisions).toEqual(revisions);
    const restored = await restoreCollabRevision({ ...api, revisionId });
    expect(restored.revision?.cause).toBe("restore");
    expect((await read()).markdown).toBe("Alpha\n\nBeta");
    const outsider = await createTestAccount(await service.d1());
    expect(
      (
        await service.fetch(path, {
          headers: { Authorization: `Bearer ${outsider.sessionToken}` },
        })
      ).status,
    ).toBe(404);
  } finally {
    await service.dispose();
    rmSync(persistRoot, { recursive: true, force: true });
  }
});
