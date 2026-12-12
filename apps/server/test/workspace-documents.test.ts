import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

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

it("merges detached Document edits to different blocks and rejects a stale same-block edit", async () => {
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
      body: JSON.stringify({ name: "Handbook", key: "HAN", color: "tile-1" }),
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
    await service.restart();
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
