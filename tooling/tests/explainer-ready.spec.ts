import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { TerminalDirectoryService } from "../../packages/daemon-protocol/src/index.ts";
import { cleanUp, startCore } from "./core-fixture.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";
import { connectProtoLocalDaemon } from "./proto-backend/index.ts";
import { openPlace, sidebarOf } from "./web-shell-page.ts";
import { enterSpace, input, openComputerPage } from "./web-space-page.ts";
import { space, writeSpaces } from "./web-spaces.ts";
import { takeControl } from "./web-terminal-page.ts";

// The browser shows a new Explainer in the list. It has had no card, no peek over the terminal and no
// mark in the sidebar since SIGO-1063; desktop-native-explainer-ready.spec.ts covers the card and the
// peek on Desktop.

test("shows a published Explainer without changing the publishing PTY", async ({ browser }) => {
  test.skip(!process.env.SIGO_TEST_HC, "Requires the real isolated herdr-core PTY probe.");
  test.setTimeout(90_000);
  const root = mkdtempSync("/tmp/sigo-ready-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let linked: LinkedEnvironment | undefined;
  try {
    core = await startCore(join(root, "core"), "explainer-ready");
    const { probe, socketPath } = core;
    linked = await startLinkedEnvironment({ browser, root, coreSocket: socketPath });
    const { owner, site, target } = linked;
    await writeSpaces(socketPath, [space("work", "t7")]);
    const daemon = await connectProtoLocalDaemon(join(root, "state"));
    const { directory } = await daemon.rpc
      .unary(TerminalDirectoryService.method.listDirectory, {})
      .finally(() => daemon.close());
    const coreId = directory?.cores[0]?.coreId;
    if (!coreId) throw new Error("The isolated terminal core did not register.");

    const page = await openComputerPage(browser, linked);
    await enterSpace(page, "work");
    await takeControl(page);
    await page.keyboard.press("a");
    await expect.poll(async () => (await probe()).keys).toBe("61");
    const before = await probe();
    const expectUnchanged = async () => {
      const { grid, winches, keys } = await probe();
      expect({ grid, winches, keys }).toEqual({
        grid: before.grid,
        winches: before.winches,
        keys: "61",
      });
    };

    const title = "How a terminal reaches your phone";
    const published = await site.service.fetch("/v1/explainers", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${owner.sessionToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        title,
        html: `<h1>${title}</h1><p>A terminal keeps running while you read.</p>`,
        origin: {
          environmentId: target.environmentId,
          terminal: { coreId, address: "t7" },
          conversation: { agent: "codex", id: "t7" },
        },
        sourceNote: "Based on the server retry contract.",
        fileKey: "a".repeat(64),
        publishId: randomUUID(),
      }),
    });
    expect(published.status).toBe(201);
    z.object({ id: z.uuid() }).parse(await published.json());

    await expect(input(page)).toBeFocused();
    await expectUnchanged();
    await openPlace(page, "Workspaces");
    await sidebarOf(page).getByRole("link", { name: "My Explainers" }).click();
    await page.getByRole("link", { name: new RegExp(title) }).click();
    await expect(
      page.frameLocator('iframe[title="Explainer content"]').getByRole("heading", { name: title }),
    ).toBeVisible();
    // Opening the page leaves the terminal, so the computer gives it its own size again (ADR-0095).
    expect((await probe()).keys).toBe("61");
    await page.goBack();
    await page.goBack();
    await page.goBack();
    await takeControl(page);
    await expect.poll(async () => (await probe()).grid).toEqual(before.grid);
    await page.keyboard.press("b");
    await expect.poll(async () => (await probe()).keys).toBe("6162");
    await page.context().close();
  } finally {
    await cleanUp(
      () => linked?.dispose(),
      () => core?.stop(),
    );
    rmSync(root, { recursive: true, force: true });
  }
});
