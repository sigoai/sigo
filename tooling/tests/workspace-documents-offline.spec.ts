import {
  expect,
  test,
  type BrowserContext,
  type Locator,
  type Page,
  type WebSocket,
} from "@playwright/test";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { addWorkspaceMember } from "../../apps/server/test/workspaces.ts";
import {
  CREATE_DOCUMENT_MUTATION,
  GET_DOCUMENT_QUERY,
  createDocumentId,
  documentShortIdFromId,
  workspaceDocumentSchema,
} from "../../contexts/documents/src/contract.ts";
import { createWorkspaceHttpClient } from "../../contexts/workspaces/src/client.ts";
import { workspaceSchema } from "../../contexts/workspaces/src/contract.ts";
import { openCollabDocument } from "../../packages/collab/src/client.ts";
import {
  COLLAB_COMPACTION_THRESHOLD_BYTES,
  COLLAB_XML_FRAGMENT_NAME,
  formatDocumentBodyRoomId,
} from "../../packages/collab/src/schema.ts";
import { signInAs, startAccountSite } from "./account-fixture.ts";

// End-to-end acceptance tests for SIGO-800 (ADR-0069, Decision 0077):
// 1. Mark parent Document `Available offline` -> go offline -> open & edit parent AND never-opened child -> reconnect syncs.
// 2. Unpinning a recently-opened parent keeps its body via `recent` while evicting unvisited descendants.
// 3. Interrupted download stays hidden offline and direct navigation refuses to open half-downloaded content.
// 4. Reconnect state-vector sync skips unchanged Documents (`changed: false`, no `update` payload) and fetches only deltas.
// 5. Offline create, move, and delete sync cleanly on reconnect.
// 6. Long-offline edit on an offline-available Document + >250 KB server compaction (gen-1 -> gen-2) replays without loss.

test.use({ viewport: { width: 1440, height: 900 } });

function treeRow(page: Page, docId: string): Locator {
  return page.locator(`[data-slot="document-tree-row"][data-document-id="${docId}"]`);
}

function docUrl(
  webOrigin: string,
  serviceOrigin: string,
  address: string,
  slug: string,
  docId: string,
): string {
  const url = new URL("/", webOrigin);
  url.searchParams.set("service", serviceOrigin);
  url.pathname = `/${address}/documents/${slug}-${documentShortIdFromId(docId)}`;
  return url.href;
}

async function seedDocumentBody(
  serviceOrigin: string,
  token: string,
  workspaceId: string,
  documentId: string,
  markdown: string,
): Promise<void> {
  const session = openCollabDocument({
    workspaceId,
    roomId: formatDocumentBodyRoomId(documentId),
    serviceOrigin,
    getToken: () => token,
    persistence: false,
  });
  try {
    await session.synced;
    session.setMarkdown(markdown);
    await new Promise<void>((resolve) => setTimeout(resolve, 250));
  } finally {
    await session.destroy();
  }
}

async function compactDocumentRoomViaInflation(
  serviceOrigin: string,
  workspaceId: string,
  documentId: string,
  tokenA: string,
  tokenB: string,
): Promise<void> {
  const roomId = formatDocumentBodyRoomId(documentId);
  const clientA = openCollabDocument({
    workspaceId,
    roomId,
    serviceOrigin,
    getToken: () => tokenA,
    persistence: false,
  });
  const clientB = openCollabDocument({
    workspaceId,
    roomId,
    serviceOrigin,
    getToken: () => tokenB,
    persistence: false,
  });
  try {
    await Promise.all([clientA.synced, clientB.synced]);
    expect(clientA.getGeneration()).toBe(1);

    const marker = "OFFLINEINFLATE:";
    clientA.appendParagraph(`${marker}${"a".repeat(26_000)}`);
    await expect.poll(() => clientB.getMarkdown(), { timeout: 10_000 }).toContain(marker);

    const fragment = clientB.document.getXmlFragment(COLLAB_XML_FRAGMENT_NAME);
    const children = fragment.toArray();
    const targetEl = children[children.length - 1] as
      | { get(idx: number): { insert(pos: number, str: string): void; length: number } }
      | undefined;
    if (!targetEl) throw new Error("Expected inflated paragraph element");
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

  // Server compacts asynchronously once close events leave the room empty; give the close handler a
  // brief quiet window before probing so aggressive reconnects cannot starve empty-room compaction.
  await new Promise<void>((resolve) => setTimeout(resolve, 250));
  const readGeneration = async () => {
    const candidate = openCollabDocument({
      workspaceId,
      roomId,
      serviceOrigin,
      getToken: () => tokenA,
      persistence: false,
    });
    try {
      await candidate.synced;
      return candidate.getGeneration();
    } finally {
      await candidate.destroy();
    }
  };
  await expect.poll(readGeneration, { timeout: 15_000, intervals: [250, 500, 1_000] }).toBe(2);

  // Confirm room compacted to generation 2 on empty.
  const probe = openCollabDocument({
    workspaceId,
    roomId,
    serviceOrigin,
    getToken: () => tokenA,
    persistence: false,
  });
  try {
    await probe.synced;
    expect(probe.getGeneration()).toBe(2);
    expect(probe.getStateByteLength()).toBeLessThan(COLLAB_COMPACTION_THRESHOLD_BYTES / 2);
  } finally {
    await probe.destroy();
  }
}

async function toggleAvailableOffline(page: Page, docId: string, expectedChecked: boolean) {
  await treeRow(page, docId).click({ button: "right" });
  const rowMenu = page.locator('[data-slot="document-row-menu"]');
  await expect(rowMenu).toBeVisible();
  const toggle = rowMenu.getByRole("menuitemcheckbox", { name: "Available offline" });
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", String(expectedChecked));
  await page.keyboard.press("Escape");
  await expect(rowMenu).toHaveCount(0);
}

test.describe("Workspace Documents offline availability by reasons (SIGO-800)", () => {
  test.setTimeout(180_000);

  test("pinning subtree, multi-reason retention, interrupted download gate, state-vector reconnect sync, offline CRUD, and compaction replay", async ({
    browser,
  }) => {
    const site = await startAccountSite();
    const contexts: BrowserContext[] = [];

    async function createAuthedPage(sessionToken: string) {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      contexts.push(context);
      const page = await context.newPage();
      await signInAs(page, site.service, sessionToken);
      return { context, page };
    }

    try {
      const { service } = site;
      const d1 = await service.d1();
      const leen = await createTestAccount(d1, { name: "Leen" });
      const mei = await createTestAccount(d1, { name: "Mei" });
      const carol = await createTestAccount(d1, { name: "Carol" });

      const createdWs = await service.fetch("/v1/workspaces", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${leen.sessionToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name: "Offline Docs",
          key: "OFF",
          address: "offline-docs",
          color: "tile-1",
        }),
      });
      expect(createdWs.status).toBe(201);
      const workspace = workspaceSchema.parse(await createdWs.json());
      await addWorkspaceMember(d1, workspace.id, mei, { role: "member", invitedBy: leen });
      await addWorkspaceMember(d1, workspace.id, carol, { role: "member", invitedBy: leen });

      const leenClient = createWorkspaceHttpClient({
        serviceOrigin: service.origin.origin,
        workspaceId: workspace.id,
        getToken: () => leen.sessionToken,
      });

      const parentId = createDocumentId();
      const childId = createDocumentId();
      const grandchildId = createDocumentId();
      const uncachedSiblingId = createDocumentId();
      const interruptedId = createDocumentId();
      const steadyDocId = createDocumentId();
      const mutableDocId = createDocumentId();
      const deleteTargetId = createDocumentId();
      const compactionDocId = createDocumentId();

      for (const payload of [
        { id: parentId, title: "Release Handbook", sortKey: "a1" },
        { id: childId, title: "Deploy Checklist", parentId, sortKey: "a1" },
        { id: grandchildId, title: "Rollback Notes", parentId: childId, sortKey: "a1" },
        { id: uncachedSiblingId, title: "Remote Only Spec", sortKey: "a2" },
        { id: interruptedId, title: "Interrupted Guide", sortKey: "a3" },
        { id: steadyDocId, title: "Steady Reference", sortKey: "a4" },
        { id: mutableDocId, title: "Mutable Notes", sortKey: "a5" },
        { id: deleteTargetId, title: "Scratch Pad", sortKey: "a6" },
        { id: compactionDocId, title: "Compaction Spec", sortKey: "a7" },
      ]) {
        await leenClient.mutate({
          mutationId: crypto.randomUUID(),
          type: CREATE_DOCUMENT_MUTATION,
          payload,
        });
      }

      await seedDocumentBody(
        service.origin.origin,
        leen.sessionToken,
        workspace.id,
        parentId,
        "Parent initial content.",
      );
      await seedDocumentBody(
        service.origin.origin,
        leen.sessionToken,
        workspace.id,
        childId,
        "Child never-opened body content.",
      );
      await seedDocumentBody(
        service.origin.origin,
        leen.sessionToken,
        workspace.id,
        grandchildId,
        "Grandchild inherited body content.",
      );
      await seedDocumentBody(
        service.origin.origin,
        leen.sessionToken,
        workspace.id,
        interruptedId,
        "Interrupted guide secret content.",
      );
      await seedDocumentBody(
        service.origin.origin,
        leen.sessionToken,
        workspace.id,
        steadyDocId,
        "Steady unchanged body.",
      );
      await seedDocumentBody(
        service.origin.origin,
        leen.sessionToken,
        workspace.id,
        mutableDocId,
        "Mutable original body.",
      );
      await seedDocumentBody(
        service.origin.origin,
        leen.sessionToken,
        workspace.id,
        compactionDocId,
        "Alpha block\n\nBravo block",
      );

      const { context: leenContext, page: leenPage } = await createAuthedPage(leen.sessionToken);
      const { page: meiPage } = await createAuthedPage(mei.sessionToken);

      await leenPage.goto(
        docUrl(
          site.webOrigin,
          service.origin.origin,
          workspace.address,
          "release-handbook",
          parentId,
        ),
      );
      const bodyBox = leenPage.getByRole("textbox", { name: "Document body" });
      await expect(bodyBox).toContainText("Parent initial content.", { timeout: 20_000 });

      // 1. Pin `Release Handbook` (`Available offline` -> ON): child & grandchild inherit and download completely.
      const childDownload = leenPage.waitForResponse(
        (res) =>
          res.url().includes(`/rooms/document-body%3A${childId}/sync`) && res.status() === 200,
      );
      const grandchildDownload = leenPage.waitForResponse(
        (res) =>
          res.url().includes(`/rooms/document-body%3A${grandchildId}/sync`) && res.status() === 200,
      );
      await toggleAvailableOffline(leenPage, parentId, true);
      await Promise.all([childDownload, grandchildDownload]);

      // Expand parent & child so descendants are visible in the tree.
      await leenPage.getByRole("button", { name: "Expand Release Handbook" }).click();
      await leenPage.getByRole("button", { name: "Expand Deploy Checklist" }).click();
      await expect(treeRow(leenPage, childId)).toBeVisible();
      await expect(treeRow(leenPage, grandchildId)).toBeVisible();

      // Also pin `Steady Reference`, `Mutable Notes`, `Scratch Pad`, and `Compaction Spec` so they are offline-ready.
      for (const id of [steadyDocId, mutableDocId, deleteTargetId, compactionDocId]) {
        const done = leenPage.waitForResponse(
          (res) => res.url().includes(`/rooms/document-body%3A${id}/sync`) && res.status() === 200,
        );
        await toggleAvailableOffline(leenPage, id, true);
        await done;
      }

      // 2. Simulate an interrupted download for `Interrupted Guide` (abort its `/sync` request mid-flight).
      let abortInterruptedSync = true;
      await leenPage.route(`**/rooms/document-body%3A${interruptedId}/sync`, async (route) => {
        if (abortInterruptedSync) {
          await route.abort("internetdisconnected");
          return;
        }
        await route.continue();
      });
      await toggleAvailableOffline(leenPage, interruptedId, true);
      // Give the aborted fetch a beat to settle.
      await leenPage.waitForTimeout(200);

      // Go OFFLINE!
      await leenContext.setOffline(true);
      await expect(leenPage.locator('[data-slot="document-tree-offline-note"]')).toHaveText(
        "Offline. Showing the Documents kept in this browser.",
      );

      // Uncached sibling AND interrupted-download doc MUST be hidden from the offline tree!
      await expect(treeRow(leenPage, uncachedSiblingId)).toHaveCount(0);
      await expect(treeRow(leenPage, interruptedId)).toHaveCount(0);
      // Pinned parent + inherited children MUST be visible!
      await expect(treeRow(leenPage, parentId)).toBeVisible();
      await expect(treeRow(leenPage, childId)).toBeVisible();
      await expect(treeRow(leenPage, grandchildId)).toBeVisible();

      // Edit parent offline.
      await bodyBox.click();
      await leenPage.keyboard.press("End");
      await leenPage.keyboard.type(" Parent offline edit.");
      await expect(bodyBox).toContainText("Parent offline edit.");

      // Open NEVER-OPENED child offline, verify its downloaded body, and edit it offline!
      await treeRow(leenPage, childId)
        .getByRole("button", { name: "Deploy Checklist", exact: true })
        .click();
      await expect(bodyBox).toContainText("Child never-opened body content.", { timeout: 10_000 });
      await bodyBox.click();
      await leenPage.keyboard.press("End");
      await leenPage.keyboard.type(" Child offline edit.");
      await expect(bodyBox).toContainText("Child offline edit.");

      // Directly navigating offline (SPA URL navigation) to the interrupted-download Document refuses to show half-downloaded content!
      const interruptedHref = docUrl(
        site.webOrigin,
        service.origin.origin,
        workspace.address,
        "interrupted-guide",
        interruptedId,
      );
      await leenPage.evaluate((href) => {
        window.history.pushState(null, "", href);
        window.dispatchEvent(new PopStateEvent("popstate"));
      }, interruptedHref);
      await expect(leenPage.locator('[data-slot="document-offline-unavailable"]')).toBeVisible({
        timeout: 10_000,
      });
      await expect(leenPage.locator('[data-slot="document-offline-unavailable"]')).toContainText(
        "Not available offline",
      );
      await expect(leenPage.locator('[data-slot="document-body-editor"]')).toHaveCount(0);

      // Return to `Release Handbook` (still offline) and perform offline Create, Move, and Delete!
      await treeRow(leenPage, parentId)
        .getByRole("button", { name: "Release Handbook", exact: true })
        .click();
      await expect(bodyBox).toContainText("Parent offline edit.");

      // Offline Create:
      await leenPage.locator('[data-slot="document-tree-new"]').click();
      const titleBox = leenPage.getByRole("textbox", { name: "Document title" });
      await titleBox.click();
      await leenPage.keyboard.type("Offline Created Doc");
      await bodyBox.click();
      await leenPage.keyboard.type("Body authored while offline.");
      await expect(bodyBox).toContainText("Body authored while offline.");

      // Offline Move: move `Scratch Pad` under `Steady Reference`, then Delete `Scratch Pad`.
      await treeRow(leenPage, deleteTargetId).click({ button: "right" });
      await leenPage
        .locator('[data-slot="document-row-menu"]')
        .getByRole("menuitem", { name: "Move to…" })
        .click();
      await leenPage
        .locator('[data-slot="document-move-dialog"]')
        .locator(`[data-move-target="${steadyDocId}"]`)
        .click();
      await expect(treeRow(leenPage, deleteTargetId)).toHaveAttribute("aria-level", "2");

      // Offline Move `Mutable Notes` under `Release Handbook` (stays active so we verify move on reconnect).
      await treeRow(leenPage, mutableDocId).click({ button: "right" });
      await leenPage
        .locator('[data-slot="document-row-menu"]')
        .getByRole("menuitem", { name: "Move to…" })
        .click();
      await leenPage
        .locator('[data-slot="document-move-dialog"]')
        .locator(`[data-move-target="${parentId}"]`)
        .click();
      await expect(treeRow(leenPage, mutableDocId)).toHaveAttribute("aria-level", "2");

      // Offline Delete `Scratch Pad`:
      await treeRow(leenPage, deleteTargetId).click({ button: "right" });
      await leenPage
        .locator('[data-slot="document-row-menu"]')
        .getByRole("menuitem", { name: "Delete" })
        .click();
      await expect(treeRow(leenPage, deleteTargetId)).toHaveCount(0);

      // While Leen is STILL offline:
      // - Mei modifies ONLY `Mutable Notes` (leaves `Steady Reference` completely untouched!)
      await seedDocumentBody(
        service.origin.origin,
        mei.sessionToken,
        workspace.id,
        mutableDocId,
        "Mutable original body.\n\nMei remote delta update.",
      );

      // Record `/sync` responses on reconnect!
      const reconnectSyncResponses = new Map<string, Record<string, unknown>>();
      leenPage.on("response", (res) => {
        const url = res.url();
        if (!url.includes("/sync") || res.status() !== 200) return;
        for (const id of [steadyDocId, mutableDocId, interruptedId]) {
          if (url.includes(`/rooms/document-body%3A${id}/sync`)) {
            void res
              .json()
              .then((body: unknown) => {
                if (typeof body === "object" && body !== null) {
                  reconnectSyncResponses.set(id, body as Record<string, unknown>);
                }
              })
              .catch(() => undefined);
          }
        }
      });

      // Allow `Interrupted Guide` to download on reconnect too.
      abortInterruptedSync = false;

      // 3. Reconnect!
      await leenContext.setOffline(false);

      // Verify state-vector incremental reconnect sync:
      // - `Steady Reference` (unchanged) returns `up_to_date` with `changed: false` and NO `update` payload!
      // - `Mutable Notes` (changed by Mei) returns `delta` with `changed: true`!
      await expect
        .poll(() => reconnectSyncResponses.get(steadyDocId), { timeout: 20_000 })
        .toEqual({
          kind: "up_to_date",
          changed: false,
          generation: 1,
          pushed: false,
        });
      await expect
        .poll(() => reconnectSyncResponses.get(mutableDocId)?.changed, { timeout: 20_000 })
        .toBe(true);
      expect(reconnectSyncResponses.get(mutableDocId)?.kind).toBe("delta");

      // Verify offline edits on parent, child, and offline-created doc synced to Mei!
      await meiPage.goto(
        docUrl(
          site.webOrigin,
          service.origin.origin,
          workspace.address,
          "release-handbook",
          parentId,
        ),
      );
      await expect(meiPage.getByRole("textbox", { name: "Document body" })).toContainText(
        "Parent offline edit.",
        { timeout: 20_000 },
      );

      await meiPage.goto(
        docUrl(
          site.webOrigin,
          service.origin.origin,
          workspace.address,
          "deploy-checklist",
          childId,
        ),
      );
      await expect(meiPage.getByRole("textbox", { name: "Document body" })).toContainText(
        "Child offline edit.",
        { timeout: 20_000 },
      );

      // Verify offline Create, Move, and Delete all synced to server!
      await expect
        .poll(
          async () => {
            const res = await leenClient.query({ type: "documents.list", payload: null });
            const list = res.result as Array<{
              id: string;
              title: string;
              parentId: string | null;
              deletedAt: number | null;
            }>;
            const created = list.find((d) => d.title === "Offline Created Doc");
            const moved = list.find((d) => d.id === mutableDocId);
            const deleted = list.find((d) => d.id === deleteTargetId);
            return {
              hasCreated: Boolean(created),
              movedParent: moved?.parentId ?? null,
              deleted: deleted?.deletedAt !== null,
            };
          },
          { timeout: 20_000 },
        )
        .toEqual({
          hasCreated: true,
          movedParent: parentId,
          deleted: true,
        });

      // Verify offline-created Document body persisted on server too!
      const listRes = await leenClient.query({ type: "documents.list", payload: null });
      const offlineCreated = (listRes.result as Array<{ id: string; title: string }>).find(
        (d) => d.title === "Offline Created Doc",
      );
      expect(offlineCreated).toBeDefined();
      await expect
        .poll(
          async () => {
            const res = await leenClient.query({
              type: GET_DOCUMENT_QUERY,
              payload: offlineCreated!.id,
            });
            return workspaceDocumentSchema.parse(res.result).markdown;
          },
          { timeout: 15_000 },
        )
        .toContain("Body authored while offline.");

      // 4. Multi-reason retention: unpin `Release Handbook` -> `Release Handbook` (opened = recent) STAYS offline-available,
      //    while never-opened `Rollback Notes` (grandchild, inherited-only) EVICTS and disappears offline!
      await toggleAvailableOffline(leenPage, parentId, false);
      await leenPage.waitForTimeout(200);
      await leenContext.setOffline(true);
      await expect(treeRow(leenPage, parentId)).toBeVisible();
      await expect(treeRow(leenPage, grandchildId)).toHaveCount(0);
      // And `Mutable Notes` now has Mei's delta available offline!
      await treeRow(leenPage, mutableDocId)
        .getByRole("button", { name: "Mutable Notes", exact: true })
        .click();
      await expect(bodyBox).toContainText("Mei remote delta update.", { timeout: 10_000 });
      await leenContext.setOffline(false);

      // 5. Long-offline edit + >250 KB server compaction (gen-1 -> gen-2) -> reconnect replays without loss!
      const compactionSockets: WebSocket[] = [];
      const compactionRoomEncoded = encodeURIComponent(formatDocumentBodyRoomId(compactionDocId));
      const onCompactionSocket = (ws: WebSocket) => {
        const url = ws.url();
        if (url.includes(compactionRoomEncoded) || url.includes(compactionDocId)) {
          compactionSockets.push(ws);
        }
      };
      leenPage.on("websocket", onCompactionSocket);
      try {
        await treeRow(leenPage, compactionDocId)
          .getByRole("button", { name: "Compaction Spec", exact: true })
          .click();
        await expect(bodyBox).toContainText("Alpha block", { timeout: 15_000 });
        await expect(bodyBox).toContainText("Bravo block");
        await expect.poll(() => compactionSockets.length, { timeout: 10_000 }).toBeGreaterThan(0);

        // Navigate away to `Steady Reference` and wait for Compaction Spec's gen-1 socket close
        // handshake to finish BEFORE going offline; cutting the network earlier leaves a half-open
        // socket on the Durable Object that prevents empty-room compaction.
        await treeRow(leenPage, steadyDocId)
          .getByRole("button", { name: "Steady Reference", exact: true })
          .click();
        await expect(bodyBox).toContainText("Steady unchanged body.", { timeout: 10_000 });
        await expect
          .poll(() => compactionSockets.every((ws) => ws.isClosed()), { timeout: 10_000 })
          .toBe(true);
      } finally {
        leenPage.off("websocket", onCompactionSocket);
      }

      await leenContext.setOffline(true);
      // Open `Compaction Spec` offline (gen-1 from IndexedDB) and edit ONLY `Alpha block`.
      await treeRow(leenPage, compactionDocId)
        .getByRole("button", { name: "Compaction Spec", exact: true })
        .click();
      await expect(bodyBox).toContainText("Alpha block", { timeout: 10_000 });
      await bodyBox.locator("p", { hasText: "Alpha block" }).click();
      await leenPage.keyboard.press("End");
      await leenPage.keyboard.type(" offlineLeenCompaction");
      await expect(bodyBox).toContainText("Alpha block offlineLeenCompaction");

      // While Leen is offline, Mei & Carol inflate `Compaction Spec` past 250 KB -> gen-1 -> gen-2 compaction!
      await compactDocumentRoomViaInflation(
        service.origin.origin,
        workspace.id,
        compactionDocId,
        mei.sessionToken,
        carol.sessionToken,
      );

      // Mei opens `Compaction Spec` on gen-2 and edits untouched `Bravo block`.
      await meiPage.goto(
        docUrl(
          site.webOrigin,
          service.origin.origin,
          workspace.address,
          "compaction-spec",
          compactionDocId,
        ),
      );
      const meiBody = meiPage.getByRole("textbox", { name: "Document body" });
      await expect(meiBody).toContainText("Bravo block", { timeout: 20_000 });
      await meiBody.locator("p", { hasText: "Bravo block" }).click();
      await meiPage.keyboard.press("End");
      await meiPage.keyboard.type(" gen2MeiBravo");
      await expect(meiBody).toContainText("Bravo block gen2MeiBravo");

      // Leen reconnects: receives `stale_generation`, replays ONLY `Alpha block` edit onto gen-2!
      await leenContext.setOffline(false);
      await expect(meiBody).toContainText("Alpha block offlineLeenCompaction", { timeout: 25_000 });
      await expect(meiBody).toContainText("Bravo block gen2MeiBravo", { timeout: 25_000 });
      await expect(bodyBox).toContainText("Alpha block offlineLeenCompaction", { timeout: 25_000 });
      await expect(bodyBox).toContainText("Bravo block gen2MeiBravo", { timeout: 25_000 });
    } finally {
      await Promise.allSettled(contexts.map((ctx) => ctx.close()));
      await site.dispose();
    }
  });
});
