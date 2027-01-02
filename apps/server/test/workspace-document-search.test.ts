import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  CREATE_DOCUMENT_MUTATION,
  DOCUMENTS_SEARCH_PATH,
  createDocumentId,
  documentSearchResponseSchema,
} from "@sigo/documents/contract";
import { createWorkspaceHttpClient } from "@sigo/workspaces/client";
import { expect, it, vi } from "vitest";
import { z } from "zod";

import { createTestAccount } from "./accounts.ts";
import { startService, type TestService } from "./service.ts";
import { addWorkspaceMember } from "./workspaces.ts";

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

async function seedDocumentBody(
  service: TestService,
  token: string,
  workspaceId: string,
  documentId: string,
  markdown: string,
): Promise<void> {
  const auth = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  };
  const path = `/v1/workspaces/${workspaceId}/rooms/document-body%3A${documentId}/document`;
  const initial = await service.fetch(path, { headers: auth });
  expect(initial.status).toBe(200);
  const { base } = z.object({ base: z.string() }).parse(await initial.json());
  const saved = await service.fetch(path, {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ base, markdown, decisions: [] }),
  });
  expect(saved.status).toBe(200);
}

it("searches Documents across member Workspaces via DO SQLite FTS5 with CJK words, English prefixes, and auth enforcement", async () => {
  const persistRoot = mkdtempSync(join(tmpdir(), "sigo-document-search-"));
  const service = await startService({ persistRoot });
  try {
    const d1 = await service.d1();
    const leen = await createTestAccount(d1, { name: "Leen", email: "leen@example.com" });
    const mei = await createTestAccount(d1, { name: "Mei", email: "mei@example.com" });
    const eve = await createTestAccount(d1, { name: "Eve", email: "eve@example.com" });

    const createWs = async (token: string, name: string, key: string) => {
      const res = await service.fetch("/v1/workspaces", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ name, key, address: key.toLowerCase(), color: "tile-1" }),
      });
      expect(res.status).toBe(201);
      return z.object({ id: z.string() }).parse(await res.json());
    };

    const payments = await createWs(leen.sessionToken, "Payments", "PAY");
    const ops = await createWs(mei.sessionToken, "Ops", "OPS");
    const secret = await createWs(eve.sessionToken, "Secret", "SEC");
    await addWorkspaceMember(d1, ops.id, leen, { invitedBy: mei });

    const createDoc = async (token: string, workspaceId: string, title: string) => {
      const id = createDocumentId();
      const sync = createWorkspaceHttpClient({
        serviceOrigin: service.origin.origin,
        workspaceId,
        getToken: () => token,
        fetch: workerFetch(service),
      });
      await sync.mutate({
        type: CREATE_DOCUMENT_MUTATION,
        mutationId: crypto.randomUUID(),
        payload: { id, title },
      });
      return id;
    };

    const archDocId = await createDoc(leen.sessionToken, payments.id, "Architecture Spec");
    const tsTitleDocId = await createDoc(mei.sessionToken, ops.id, "TypeScript Runbook");
    const secretDocId = await createDoc(eve.sessionToken, secret.id, "Secret Plan");

    await seedDocumentBody(
      service,
      leen.sessionToken,
      payments.id,
      archDocId,
      "全栈架构支持中文词语检索，以及日本語テキスト和データベース同期，加上 TypeScript 前缀匹配。",
    );
    await seedDocumentBody(
      service,
      mei.sessionToken,
      ops.id,
      tsTitleDocId,
      "Operations checklist covering 中文词语 verification.",
    );
    await seedDocumentBody(
      service,
      eve.sessionToken,
      secret.id,
      secretDocId,
      "Confidential 中文词语 and TypeScript notes.",
    );

    const searchAsLeen = async (query: string) => {
      const res = await service.fetch(
        `${DOCUMENTS_SEARCH_PATH}?q=${encodeURIComponent(query)}&prefer=${encodeURIComponent(payments.id)}`,
        { headers: { Authorization: `Bearer ${leen.sessionToken}` } },
      );
      expect(res.status).toBe(200);
      return documentSearchResponseSchema.parse(await res.json());
    };

    // Auth & query validation.
    expect((await service.fetch(`${DOCUMENTS_SEARCH_PATH}?q=test`)).status).toBe(401);
    expect(
      (
        await service.fetch(`${DOCUMENTS_SEARCH_PATH}?q=c`, {
          headers: { Authorization: `Bearer ${leen.sessionToken}` },
        })
      ).status,
    ).toBe(400);

    // Wait for CollabRoom BodySettled (2s debounce alarm) to flush derived text into DO SQLite FTS5.
    const zh = await vi.waitFor(
      async () => {
        const result = await searchAsLeen("中文词语");
        expect(result.incomplete).toBe(false);
        expect(result.hits.map((h) => h.documentId).toSorted()).toEqual(
          [archDocId, tsTitleDocId].toSorted(),
        );
        return result;
      },
      { timeout: 10_000, interval: 250 },
    );
    expect(zh.hits.some((h) => h.documentId === secretDocId)).toBe(false);
    expect(zh.hits.find((h) => h.documentId === archDocId)?.snippet).toContain("中文词语检索");

    // Japanese word & Katakana prefix matches in DO SQLite FTS5.
    const ja = await searchAsLeen("データベース");
    expect(ja.hits.map((h) => h.documentId)).toEqual([archDocId]);
    expect(ja.hits[0]?.snippet).toContain("データベース同期");

    const jaPrefix = await searchAsLeen("データ");
    expect(jaPrefix.hits.map((h) => h.documentId)).toEqual([archDocId]);

    // English prefix matches both; title hit in Ops ranks ahead of body hit in Payments.
    const enPrefix = await searchAsLeen("types");
    expect(enPrefix.hits.map((h) => h.documentId)).toEqual([tsTitleDocId, archDocId]);
    expect(enPrefix.hits[0]?.matchedIn).toBe("title");
    expect(enPrefix.hits[1]?.matchedIn).toBe("body");

    // Removing Leen from Ops immediately drops Ops Documents from search.
    const removed = await service.fetch(`/v1/workspaces/${ops.id}/members/${leen.accountId}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${mei.sessionToken}` },
    });
    expect(removed.status).toBe(200);
    const afterRemoval = await searchAsLeen("中文词语");
    expect(afterRemoval.hits.map((h) => h.documentId)).toEqual([archDocId]);
  } finally {
    await service.dispose();
    rmSync(persistRoot, { recursive: true, force: true });
  }
});
