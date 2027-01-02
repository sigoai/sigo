import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { initialWorkspaceSyncRequest } from "../../apps/server/test/workspace-sync-request.ts";
import { addWorkspaceMember } from "../../apps/server/test/workspaces.ts";
import {
  CREATE_DOCUMENT_MUTATION,
  createDocumentId,
  documentShortIdFromId,
} from "../../contexts/documents/src/contract.ts";
import { createWorkspaceHttpClient } from "../../contexts/workspaces/src/client.ts";
import { workspaceSchema } from "../../contexts/workspaces/src/contract.ts";
import { openCollabDocument } from "../../packages/collab/src/client.ts";
import {
  COLLAB_COMPACTION_THRESHOLD_BYTES,
  COLLAB_XML_FRAGMENT_NAME,
  formatDocumentBodyRoomId,
  formatTaskDescriptionRoomId,
} from "../../packages/collab/src/schema.ts";
import { signInAs, startAccountSite, startLocalService } from "./account-fixture.ts";
import { startCore } from "./core-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";
import { pageUrl } from "./page-url.ts";
import { taskViewTab } from "./task-toolbar.ts";

// E2E verification for SIGO-791 (ADR-0069): real Chromium browser offline edits replayed safely
// after real >250 KB CollabRoom compaction (gen-1 -> gen-2) and concurrent peer gen-2 edits.

const MOD = process.platform === "darwin" ? "Meta" : "Control";

test.use({ viewport: { width: 1440, height: 900 } });

async function openTaskPage(
  page: Page,
  localEnv: LocalEnvironment,
  service: Awaited<ReturnType<typeof startLocalService>>["service"],
  sessionToken: string,
  address: string,
  taskKey: string,
) {
  await localEnv.signIn(page);
  await signInAs(page, service, sessionToken);
  const url = pageUrl(localEnv.href, service, { kind: "task", address, taskId: taskKey });
  await page.goto(url, { waitUntil: "domcontentloaded" });
}

async function createSeededTask(
  service: Awaited<ReturnType<typeof startLocalService>>["service"],
  sessionToken: string,
  workspaceId: string,
  payload: Record<string, unknown>,
) {
  const res = await service.fetch(
    `/v1/workspaces/${workspaceId}/sync/rpc/mutate`,
    initialWorkspaceSyncRequest(
      { Authorization: `Bearer ${sessionToken}` },
      {
        mutationId: `seed-${crypto.randomUUID()}`,
        type: "tasks.create",
        payload: {
          id: crypto.randomUUID(),
          ...payload,
        },
      },
    ),
  );
  expect(res.status).toBe(200);
  const parsed = (await res.json()) as {
    json?: { result?: { task?: { id: string; identifier: string } } };
  };
  const task = parsed.json?.result?.task;
  expect(task).toBeDefined();
  return task!;
}

async function compactRoomViaHistoryInflation(
  service: Awaited<ReturnType<typeof startLocalService>>["service"],
  workspaceId: string,
  roomId: string,
  tokenA: string,
  tokenB: string,
): Promise<void> {
  const clientA = openCollabDocument({
    workspaceId,
    roomId,
    serviceOrigin: service.origin.origin,
    getToken: () => tokenA,
    persistence: false,
  });
  const clientB = openCollabDocument({
    workspaceId,
    roomId,
    serviceOrigin: service.origin.origin,
    getToken: () => tokenB,
    persistence: false,
  });

  try {
    await Promise.all([clientA.synced, clientB.synced]);
    expect(clientA.getGeneration()).toBe(1);

    const marker = "COEDITEDE2E:";
    clientA.appendParagraph(`${marker}${"a".repeat(26_000)}`);
    await expect.poll(() => clientB.getMarkdown(), { timeout: 10_000 }).toContain(marker);

    const fragment = clientB.document.getXmlFragment(COLLAB_XML_FRAGMENT_NAME);
    const children = fragment.toArray();
    const targetEl = children[children.length - 1] as
      | { get(idx: number): { insert(pos: number, str: string): void; length: number } }
      | undefined;
    if (!targetEl) throw new Error("Expected co-edited paragraph element");
    const targetText = targetEl.get(0);
    clientB.document.transact(() => {
      const initialLen = targetText.length;
      for (let pos = initialLen - 1; pos > marker.length; pos -= 2) {
        targetText.insert(pos, "b");
      }
    });

    await expect
      .poll(() => clientA.getStateByteLength(), { timeout: 10_000 })
      .toBeGreaterThan(COLLAB_COMPACTION_THRESHOLD_BYTES + 20 * 1024);
  } finally {
    await clientA.destroy();
    await clientB.destroy();
  }

  // Compaction runs after the server handles both socket closes. Each probe must
  // leave the room empty again so the server can finish compacting it.
  await expect
    .poll(
      async () => {
        const probe = openCollabDocument({
          workspaceId,
          roomId,
          serviceOrigin: service.origin.origin,
          getToken: () => tokenA,
          persistence: false,
        });
        try {
          await probe.synced;
          return {
            generation: probe.getGeneration(),
            compacted: probe.getStateByteLength() < COLLAB_COMPACTION_THRESHOLD_BYTES / 2,
          };
        } finally {
          await probe.destroy();
        }
      },
      { timeout: 15_000, intervals: [250, 500, 1_000] },
    )
    .toEqual({ generation: 2, compacted: true });
}

test.describe("CollabRoom generation compaction & offline browser replay (SIGO-791)", () => {
  test.setTimeout(120_000);

  test("replays only offline browser block edits after >250 KB server compaction without overwriting peer gen-2 edits or losing same-block concurrent edits", async ({
    browser,
    context,
    page,
  }) => {
    const root = mkdtempSync("/tmp/sigo-collab-gen-e2e-");
    const core = await startCore(join(root, "core"), "collab-gen-e2e");
    let localEnv: LocalEnvironment | undefined;
    let disposeService: (() => Promise<void>) | undefined;
    let meiContext: BrowserContext | undefined;

    try {
      localEnv = await startLocalEnvironment({ root, coreSocket: core.socketPath });
      const { service } = await startLocalService({ webOrigin: localEnv.origin });
      disposeService = () => service.dispose();
      const d1 = await service.d1();

      const leen = await createTestAccount(d1, { name: "Leen", email: "leen-gen@example.com" });
      const mei = await createTestAccount(d1, { name: "Mei", email: "mei-gen@example.com" });
      const carol = await createTestAccount(d1, { name: "Carol", email: "carol-gen@example.com" });

      const createdWs = await service.fetch("/v1/workspaces", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${leen.sessionToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name: "Compaction",
          key: "CMP",
          address: "compaction",
          color: "tile-1",
        }),
      });
      expect(createdWs.status).toBe(201);
      const workspace = (await createdWs.json()) as { id: string; address: string };
      await addWorkspaceMember(d1, workspace.id, mei, { invitedBy: leen });
      await addWorkspaceMember(d1, workspace.id, carol, { invitedBy: leen });

      const task = await createSeededTask(service, leen.sessionToken, workspace.id, {
        title: "Verify offline compaction replay",
        statusId: "status_in_progress",
        priority: "high",
        assignee: { kind: "member", accountId: leen.accountId },
        descriptionSource: "markdown",
        descriptionMarkdown: "Alpha block\n\nBravo block\n\nShared block",
      });
      const roomId = formatTaskDescriptionRoomId(task.id);

      // 1. Leen opens the Task in Chromium on gen-1 and waits for seeded blocks to sync + persist into IndexedDB.
      await openTaskPage(
        page,
        localEnv,
        service,
        leen.sessionToken,
        workspace.address,
        task.identifier,
      );
      const leenEditor = page.getByRole("textbox", { name: "Description" });
      await expect(leenEditor).toContainText("Alpha block", { timeout: 20_000 });
      await expect(leenEditor).toContainText("Bravo block");
      await expect(leenEditor).toContainText("Shared block");

      // Leave the Task detail cleanly so Leen's gen-1 socket closes on the server before going offline.
      await page.getByRole("button", { name: "Compaction", exact: true }).click();
      await expect(taskViewTab(page, "All tasks")).toBeVisible({ timeout: 15_000 });
      await taskViewTab(page, "All tasks").click();
      await expect(page.getByText("Verify offline compaction replay")).toBeVisible({
        timeout: 15_000,
      });

      // 2. Leen goes offline in the real browser context, reopens the Task from IndexedDB (gen-1 + syncedBase),
      //    and edits ONLY Alpha and Shared (leaves Bravo untouched).
      await context.setOffline(true);
      await page.getByText("Verify offline compaction replay").click();
      await expect(leenEditor).toContainText("Alpha block", { timeout: 15_000 });
      await expect(leenEditor).toHaveAttribute("contenteditable", "true");

      await leenEditor.locator("p", { hasText: "Alpha block" }).click();
      await page.keyboard.press("End");
      await page.keyboard.type(" offlineLeenAlpha");
      await expect(leenEditor).toContainText("Alpha block offlineLeenAlpha");

      await leenEditor.locator("p", { hasText: "Shared block" }).click();
      await page.keyboard.press("End");
      await page.keyboard.type(" offlineLeenShared");
      await expect(leenEditor).toContainText("Shared block offlineLeenShared");

      // 3. While Leen is offline, Mei & Carol inflate the room past 250 KB and empty it -> gen-1 -> gen-2 compaction!
      await compactRoomViaHistoryInflation(
        service,
        workspace.id,
        roomId,
        mei.sessionToken,
        carol.sessionToken,
      );

      // 4. Mei opens the Task in a second Chromium browser on gen-2 and edits untouched Bravo + Shared.
      meiContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const meiPage = await meiContext.newPage();
      await openTaskPage(
        meiPage,
        localEnv,
        service,
        mei.sessionToken,
        workspace.address,
        task.identifier,
      );
      const meiEditor = meiPage.getByRole("textbox", { name: "Description" });
      await expect(meiEditor).toContainText("Bravo block", { timeout: 20_000 });

      await meiEditor.locator("p", { hasText: "Bravo block" }).click();
      await meiPage.keyboard.press("End");
      await meiPage.keyboard.type(" gen2MeiBravo");
      await expect(meiEditor).toContainText("Bravo block gen2MeiBravo");

      await meiEditor.locator("p", { hasText: "Shared block" }).click();
      await meiPage.keyboard.press("End");
      await meiPage.keyboard.type(" gen2MeiShared");
      await expect(meiEditor).toContainText("Shared block gen2MeiShared");

      // 5. Leen reconnects -> receives stale_generation -> loads gen-2 -> replays ONLY her blockId patches!
      await context.setOffline(false);

      await expect(meiEditor).toContainText("Alpha block offlineLeenAlpha", { timeout: 20_000 });
      await expect(meiEditor).toContainText("Bravo block gen2MeiBravo");
      await expect(meiEditor).toContainText("Shared block gen2MeiShared");
      await expect(meiEditor).toContainText("Shared block offlineLeenShared");

      await expect(leenEditor).toContainText("Alpha block offlineLeenAlpha", { timeout: 20_000 });
      await expect(leenEditor).toContainText("Bravo block gen2MeiBravo");
      await expect(leenEditor).toContainText("Shared block gen2MeiShared");
      await expect(leenEditor).toContainText("Shared block offlineLeenShared");
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(meiPage.getByRole("dialog")).toHaveCount(0);

      // 6. Subsequent live typing in Leen's remounted gen-2 editor streams cleanly to Mei.
      await leenEditor.click();
      await leenEditor.press(MOD === "Meta" ? "Meta+ArrowDown" : "Control+End");
      await page.keyboard.press("Enter");
      await page.keyboard.type("PostCompactionLiveCheck");
      await expect(meiEditor).toContainText("PostCompactionLiveCheck", { timeout: 15_000 });
    } finally {
      await meiContext?.close();
      await localEnv?.dispose();
      await disposeService?.();
      await core.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

test("Document highlights, offline comments and a draft survive compaction and edit replay", async ({
  page,
  context,
  browser,
}) => {
  test.setTimeout(150_000);
  const site = await startAccountSite();
  const peer = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    const { service } = site;
    const d1 = await service.d1();
    const owner = await createTestAccount(d1, { name: "Leen" });
    const member = await createTestAccount(d1, { name: "Mei" });
    const response = await service.fetch("/v1/workspaces", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${owner.sessionToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "Comment replay",
        key: "REP",
        address: "comment-replay",
        color: "tile-1",
      }),
    });
    const workspace = workspaceSchema.parse(await response.json());
    await addWorkspaceMember(d1, workspace.id, member, { invitedBy: owner });
    const options = {
      workspaceId: workspace.id,
      serviceOrigin: service.origin.origin,
      getToken: () => owner.sessionToken,
    };
    const api = createWorkspaceHttpClient(options);
    const id = createDocumentId();
    for (const payload of [
      { id, title: "Plan" },
      { id: createDocumentId(), title: "Other" },
    ]) {
      await api.mutate({
        type: CREATE_DOCUMENT_MUTATION,
        mutationId: crypto.randomUUID(),
        payload,
      });
    }
    const roomId = formatDocumentBodyRoomId(id);
    const client = openCollabDocument({ ...options, roomId, persistence: false });
    const url = pageUrl(site.entry, service, {
      kind: "document",
      address: workspace.address,
      document: `plan-${documentShortIdFromId(id)}`,
    });
    const body = page.getByRole("textbox", { name: "Document body" });
    const peerBody = peer.getByRole("textbox", { name: "Document body" });
    const marks = body.locator('[role="mark"]');
    const field = page.getByRole("textbox", { name: "Add a comment" });
    const comment = page.getByRole("button", { name: "Comment", exact: true });
    const rail = page.getByRole("complementary", { name: "Comments" });
    async function annotate(word: string, message: string, submit = true) {
      await body.locator("p", { hasText: word }).dblclick({ position: { x: 12, y: 10 } });
      await comment.click();
      await field.pressSequentially(message);
      if (submit) await comment.click();
    }
    const socket = page.waitForEvent("websocket", (ws) => ws.url().includes(id));
    try {
      await client.synced;
      client.setMarkdown(
        "Alpha block\n\nBravo block\n\nCharlie block\n\nDelta block\n\nEcho block",
      );
      await signInAs(page, service, owner.sessionToken);
      await page.goto(url);
      await expect(body).toContainText("Charlie block", { timeout: 20000 });
    } finally {
      await client.destroy();
    }
    await annotate("Alpha", "Existing thread");
    await expect(marks).toHaveText("Alpha");
    await expect(rail).toContainText("Existing thread");
    const opened = await socket;
    await page.getByRole("button", { name: "Other", exact: true }).click();
    await expect.poll(() => opened.isClosed()).toBe(true);
    await context.setOffline(true);
    await page.getByRole("button", { name: "Plan", exact: true }).click();
    await expect(marks).toHaveText("Alpha");
    await body.locator("p").first().click();
    await page.keyboard.press("End");
    await page.keyboard.type(" offline edit");
    await annotate("Bravo", "Posted offline");
    await expect(rail).toContainText("Posted offline");
    await annotate("Delta", "Check deleted words");
    await annotate("Echo", "Check deleted block");
    await annotate("Charlie", "Draft survives", false);
    await expect(marks).toHaveText(["Alpha", "Bravo", "Charlie", "Delta", "Echo"]);

    await compactRoomViaHistoryInflation(
      service,
      workspace.id,
      roomId,
      owner.sessionToken,
      member.sessionToken,
    );
    await signInAs(peer, service, member.sessionToken);
    await peer.goto(url);
    await expect(peerBody.locator('[role="mark"]')).toHaveText("Alpha", { timeout: 20000 });
    await peerBody.locator("p", { hasText: "Bravo block" }).click();
    await peer.keyboard.press("End");
    await peer.keyboard.type(" peer edit");
    await peerBody
      .locator("p", { hasText: "Delta block" })
      .dblclick({ position: { x: 12, y: 10 } });
    await peer.keyboard.press("Backspace");
    await peerBody.locator("p", { hasText: "Echo block" }).hover();
    await peer.getByRole("button", { name: "Drag to reorder or click for block menu" }).click();
    await peer.getByRole("menuitem", { name: "Delete", exact: true }).click();
    await expect(peerBody).not.toContainText("Echo block");
    await context.setOffline(false);
    await expect(peerBody).toContainText("Alpha block offline edit", { timeout: 25000 });
    await expect(body).toContainText("Bravo block peer edit", { timeout: 25000 });
    await expect(peer.getByRole("complementary", { name: "Comments" })).toContainText(
      "Posted offline",
    );
    await expect(peerBody.locator('[role="mark"]')).toHaveText(["Alpha", "Bravo"]);
    await expect(marks).toHaveText(["Alpha", "Bravo", "Charlie"]);
    await expect(field).toHaveText("Draft survives");
    for (const reader of [page, peer]) {
      const comments = reader.getByRole("complementary", { name: "Comments" });
      const cards = comments.getByRole("region", { name: /Comments, started by/ });
      const removed = cards.filter({ hasText: "Check deleted words" });
      const detached = cards.filter({ hasText: "Check deleted block" });
      const body = reader.getByRole("textbox", { name: "Document body" });
      const bottom = async () => {
        const editor = (await body.boundingBox())!;
        return editor.y + editor.height;
      };
      await expect(removed.locator("s")).toHaveText("Delta");
      await expect
        .poll(async () => (await removed.boundingBox())!.y - (await bottom()))
        .toBeLessThan(0);
      // The inflated body puts the detached thread far outside the initial rail window.
      await reader
        .getByRole("article", { name: "Plan", exact: true })
        .evaluate((page) => (page.scrollTop = page.scrollHeight));
      await expect(detached.locator("s")).toHaveText("Echo");
      await expect(detached).toBeInViewport();
      await expect
        .poll(async () => (await detached.boundingBox())!.y - (await bottom()))
        .toBeGreaterThanOrEqual(0);
    }
  } finally {
    await context.setOffline(false);
    await peer.close();
    await site.dispose();
  }
});
