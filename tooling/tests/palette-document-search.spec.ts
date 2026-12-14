import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test, type Page } from "@playwright/test";
import { z } from "zod";

import { startHostDaemon } from "../../apps/host-daemon/src/daemon.ts";
import { createTestAccount, type TestAccount } from "../../apps/server/test/accounts.ts";
import type { TestService } from "../../apps/server/test/service.ts";
import { addWorkspaceMember } from "../../apps/server/test/workspaces.ts";
import {
  CREATE_DOCUMENT_MUTATION,
  DOCUMENTS_SEARCH_PATH,
  createDocumentId,
  documentSearchResponseSchema,
} from "../../contexts/documents/src/contract.ts";
import { createWorkspaceHttpClient } from "../../contexts/workspaces/src/client.ts";
import { signInAs, startLocalService } from "./account-fixture.ts";
import { startCore } from "./core-fixture.ts";
import { readLocalEnvironmentId, signInLocalOwner } from "./local-environment.ts";

// Full-text Document search in the Command palette (ADR-0069, SIGO-797):
// 1. Live edit a Document with Chinese, Japanese, and English content -> BodySettled indexes it in DO FTS5.
// 2. Command palette searches Chinese words, Japanese words, and English prefixes across Workspaces with snippets.
// 3. Visiting Documents records them in Command palette Recent.
// 4. Going offline searches all synced Document titles (including unvisited Documents) and locally cached bodies.

const OPEN_PALETTE = process.platform === "darwin" ? "Meta+k" : "Control+Shift+K";
const WEB_ASSETS_DIR = fileURLToPath(new URL("../../apps/web/dist", import.meta.url));
const paletteOf = (page: Page) => page.getByRole("dialog", { name: "Command palette" });

async function createWorkspace(
  service: TestService,
  owner: TestAccount,
  name: string,
  key: string,
): Promise<{ id: string }> {
  const created = await service.fetch("/v1/workspaces", {
    method: "POST",
    headers: { Authorization: `Bearer ${owner.sessionToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ name, key, color: "tile-1" }),
  });
  expect(created.status).toBe(201);
  return z.object({ id: z.string() }).parse(await created.json());
}

async function seedDocument(
  service: TestService,
  owner: TestAccount,
  workspaceId: string,
  title: string,
  bodyMarkdown?: string,
): Promise<string> {
  const id = createDocumentId();
  const client = createWorkspaceHttpClient({
    serviceOrigin: service.origin.origin,
    workspaceId,
    getToken: () => owner.sessionToken,
  });
  await client.mutate({
    type: CREATE_DOCUMENT_MUTATION,
    mutationId: crypto.randomUUID(),
    payload: { id, title },
  });
  if (bodyMarkdown) {
    const auth = {
      Authorization: `Bearer ${owner.sessionToken}`,
      "Content-Type": "application/json",
    };
    const path = `/v1/workspaces/${workspaceId}/rooms/document-body%3A${id}/document`;
    const initial = await service.fetch(path, { headers: auth });
    expect(initial.status).toBe(200);
    const { base } = z.object({ base: z.string() }).parse(await initial.json());
    const saved = await service.fetch(path, {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ base, markdown: bodyMarkdown, decisions: [] }),
    });
    expect(saved.status).toBe(200);
  }
  return id;
}

test.describe("Command palette: Document full-text & offline search (SIGO-797)", () => {
  test.setTimeout(150_000);
  test.use({ viewport: { width: 1440, height: 900 } });

  test("searches CJK and English prefix hits online with snippets, records Recent, and works offline", async ({
    context,
    page,
  }) => {
    const root = mkdtempSync("/tmp/sigo-palette-doc-search-");
    const core = await startCore(join(root, "core"), "palette-doc-search");
    const stateDir = join(root, "state");
    let stopDaemon: (() => Promise<void>) | undefined;
    let disposeService: (() => Promise<void>) | undefined;
    try {
      const started = await startHostDaemon({
        host: "cli",
        port: 0,
        webAssets: WEB_ASSETS_DIR,
        stateDirectory: stateDir,
        coreSockets: [core.socketPath],
      });
      if (started.kind !== "started") throw new Error("Expected Host daemon to start.");
      stopDaemon = () => started.hostDaemon.stop();
      const origin = started.hostDaemon.localWorkbenchUrl().origin;
      const environmentId = await readLocalEnvironmentId(origin);
      const workbenchHref = new URL(`/computers/${environmentId}`, origin).href;

      const { service } = await startLocalService({ webOrigin: origin });
      disposeService = () => service.dispose();
      const d1 = await service.d1();

      const leen = await createTestAccount(d1, { name: "Leen", email: "leen@example.com" });
      const mei = await createTestAccount(d1, { name: "Mei", email: "mei@example.com" });
      const eve = await createTestAccount(d1, { name: "Eve", email: "eve@example.com" });

      const payments = await createWorkspace(service, leen, "Payments", "PAY");
      const ops = await createWorkspace(service, mei, "Ops", "OPS");
      const secret = await createWorkspace(service, eve, "Secret", "SEC");
      await addWorkspaceMember(d1, ops.id, leen, { invitedBy: mei });

      const archDocId = await seedDocument(service, leen, payments.id, "Architecture Spec");
      await seedDocument(service, leen, payments.id, "Offline Runbook");
      await seedDocument(service, leen, payments.id, "Release Checklist");
      const opsDocId = await seedDocument(
        service,
        mei,
        ops.id,
        "Remote Operations Handbook",
        "跨空间文档支持中文词语检索与故障恢复。",
      );
      await seedDocument(
        service,
        eve,
        secret.id,
        "Secret Chinese Plan",
        "机密内容包含中文词语检索。",
      );

      await signInLocalOwner(context, stateDir, origin);
      await signInAs(page, service, leen.sessionToken);
      await page.goto(
        `${workbenchHref}?service=${encodeURIComponent(service.origin.origin)}&workspaces=${encodeURIComponent(payments.id)}&tab=documents`,
        { waitUntil: "domcontentloaded" },
      );

      // Open Release Checklist first so it settles into Command palette Recent.
      await expect(
        page.getByRole("button", { name: "Release Checklist", exact: true }),
      ).toBeVisible({
        timeout: 15_000,
      });
      await page.getByRole("button", { name: "Release Checklist", exact: true }).click();
      await expect(page.getByRole("textbox", { name: "Document title" })).toHaveText(
        "Release Checklist",
        { timeout: 15_000 },
      );
      await page.waitForTimeout(450);

      // Switch to Architecture Spec and type Chinese, Japanese, and English body text.
      await page.getByRole("button", { name: "Architecture Spec", exact: true }).click();
      await expect(page.getByRole("textbox", { name: "Document title" })).toHaveText(
        "Architecture Spec",
        { timeout: 15_000 },
      );
      const bodyEditor = page.getByRole("textbox", { name: "Document body" });
      await bodyEditor.click();
      await bodyEditor.fill(
        "我们采用全栈架构设计来实现中文词语检索，同时支持日本語テキスト和データベース同期与 TypeScript 前缀匹配。",
      );

      // Wait for CollabRoom BodySettled (2s idle) to update DO SQLite FTS5 for both Docs.
      await expect
        .poll(
          async () => {
            const res = await service.fetch(
              `${DOCUMENTS_SEARCH_PATH}?q=${encodeURIComponent("中文词语")}`,
              { headers: { Authorization: `Bearer ${leen.sessionToken}` } },
            );
            if (res.status !== 200) return [];
            const data = documentSearchResponseSchema.parse(await res.json());
            return data.hits.map((h) => h.documentId).toSorted();
          },
          { timeout: 15_000 },
        )
        .toEqual([archDocId, opsDocId].toSorted());

      // 1. Open empty Command palette -> Release Checklist appears in Recent.
      await bodyEditor.blur();
      await page.keyboard.press(OPEN_PALETTE);
      const palette = paletteOf(page);
      await expect(palette).toBeVisible();
      await expect(
        palette.locator('[data-kind="document"]', { hasText: "Release Checklist" }),
      ).toBeVisible();

      const search = palette.getByRole("combobox");

      // 2. Chinese word search hits both local Payments doc and unopened Ops doc with clean snippets; Secret never shows.
      await search.fill("中文词语");
      const archRow = palette.locator('[data-kind="document"]', { hasText: "Architecture Spec" });
      const opsRow = palette.locator('[data-kind="document"]', {
        hasText: "Remote Operations Handbook",
      });
      await expect(archRow).toBeVisible({ timeout: 10_000 });
      await expect(archRow.locator('[data-slot="palette-subtitle"]')).toContainText("中文词语检索");
      await expect(opsRow).toBeVisible({ timeout: 10_000 });
      await expect(opsRow.locator('[data-slot="palette-subtitle"]')).toContainText("Ops");
      await expect(palette.getByText("Secret Chinese Plan")).toHaveCount(0);

      // 3. Japanese word search hits Architecture Spec with raw Japanese snippet.
      await search.fill("データベース");
      await expect(archRow).toBeVisible({ timeout: 10_000 });
      await expect(archRow.locator('[data-slot="palette-subtitle"]')).toContainText(
        "データベース同期",
      );

      // 4. English prefix search hits Architecture Spec with TypeScript snippet.
      await search.fill("types");
      await expect(archRow).toBeVisible({ timeout: 10_000 });
      await expect(archRow.locator('[data-slot="palette-subtitle"]')).toContainText("TypeScript");

      // 5. Close palette, allow idle-debounced MiniSearch persistence, then go OFFLINE.
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      await expect(palette).toBeHidden();
      await page.waitForTimeout(1_500);

      await context.setOffline(true);
      try {
        await page.keyboard.press(OPEN_PALETTE);
        await expect(palette).toBeVisible();

        // Offline: title of unvisited Document ("Offline Runbook") is searchable.
        await search.fill("Offline Runbook");
        const unvisitedRow = palette.locator('[data-kind="document"]', {
          hasText: "Offline Runbook",
        });
        await expect(unvisitedRow).toBeVisible({ timeout: 5_000 });

        // Offline: body of visited Document ("Architecture Spec") is searchable in Chinese and Japanese.
        await search.fill("中文词语");
        await expect(archRow).toBeVisible({ timeout: 5_000 });
        await expect(archRow.locator('[data-slot="palette-subtitle"]')).toContainText(
          "中文词语检索",
        );

        await search.fill("データベース");
        await expect(archRow).toBeVisible({ timeout: 5_000 });
      } finally {
        await context.setOffline(false);
      }

      // 6. Navigate to remote Ops Document from Command palette when back online.
      await search.fill("Remote Operations");
      await expect(opsRow).toBeVisible({ timeout: 10_000 });
      await opsRow.click();
      await expect(palette).toBeHidden();
      await expect(page.getByRole("textbox", { name: "Document title" })).toHaveText(
        "Remote Operations Handbook",
        { timeout: 15_000 },
      );
    } finally {
      await stopDaemon?.();
      await disposeService?.();
      await core.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
