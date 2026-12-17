import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { layoutEditSchema, versionedLayoutSchema } from "../../contexts/layout/src/contract.ts";
import { LayoutService } from "../../packages/daemon-protocol/src/index.ts";
import { installApiProbe } from "./api-probe.ts";
import { cleanUp, evidenceDir, layoutRpc, startCore } from "./core-fixture.ts";
import { launchDesktop } from "./desktop-fixture.ts";
import { nativeKey } from "./desktop-keyboard.ts";
import { startLocalEnvironment } from "./local-environment.ts";

const visiblePanes = (page: Page) => page.locator('[data-slot="pane-card"]:visible');

async function splitCore(root: string, uniqueOther = false) {
  const core = await startCore(join(root, "core"), "layout-left", undefined, {
    extraTerminals: uniqueOther ? ["layout-right", "layout-successor"] : ["layout-right"],
  });
  try {
    const [right, successor] = core.extraAddresses;
    if (!right || !core.probeExtra) throw new Error("隔离 core 缺少右侧探针");
    const { probeExtra } = core;
    const leftPane = { id: "left", type: "block", content: { terminal: "t7" } };
    const rightPane = { id: "right", type: "block", content: { terminal: right } };
    const value = {
      spaces: [
        {
          id: "layout-space",
          name: "布局验收",
          folder: "",
          tabs: [
            {
              id: "split",
              name: "拆分",
              root: { id: "row", type: "row", children: [leftPane, rightPane] },
            },
            {
              id: "other",
              name: "另一标签",
              root: { ...rightPane, id: "other-pane", content: { terminal: successor ?? right } },
            },
          ],
        },
      ],
    };
    expect((await layoutRpc(core.socketPath, "doc.set", { version: 0, value })).result).toEqual({
      version: 1,
    });
    return {
      core,
      read: async () =>
        versionedLayoutSchema.parse((await layoutRpc(core.socketPath, "doc.get")).result),
      write: async (version: number, next: object) => {
        expect(
          (await layoutRpc(core.socketPath, "doc.set", { version, value: next })).result,
        ).toEqual({
          version: version + 1,
        });
      },
      value,
      successor,
      probes: async () => [await core.probe(), await probeExtra(0)],
    };
  } catch (error) {
    await core.stop();
    throw error;
  }
}

async function openWorkbench(page: Page, local: Awaited<ReturnType<typeof startLocalEnvironment>>) {
  await local.signIn(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(local.href);
  await expect(visiblePanes(page)).toHaveCount(2);
}

async function closeSplitTab(viewer: Page) {
  await viewer.getByRole("tab", { name: "拆分", exact: true }).click({ button: "right" });
  await viewer.getByRole("menuitem", { name: "Close tab (keep running)" }).click();
}

test("Web 终端输入焦点放大与恢复，同 core 另一查看者仍显示拆分", async ({
  page,
  browser,
}, testInfo) => {
  test.skip(!process.env.SIGO_TEST_HC, "需要隔离的真实 hc");
  const root = mkdtempSync("/tmp/sigo-layout-web-");
  let fixture: Awaited<ReturnType<typeof splitCore>> | undefined;
  let local: Awaited<ReturnType<typeof startLocalEnvironment>> | undefined;
  let second: Awaited<ReturnType<typeof browser.newContext>> | undefined;
  try {
    fixture = await splitCore(root);
    const { core, read, probes } = fixture;
    local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    second = await browser.newContext();
    const viewer = await second.newPage();
    await openWorkbench(viewer, local);
    await openWorkbench(page, local);
    const modifier = await page.evaluate(() =>
      /Mac|iPhone|iPad/.test(navigator.userAgent) ? "Meta" : "Control",
    );
    const shortcut = `${modifier}+Shift+Enter`;
    const tab = page.getByRole("tab", { name: "拆分", exact: true });
    await tab.focus();
    await page.keyboard.press(shortcut);
    await expect(visiblePanes(page)).toHaveCount(2);
    const left = visiblePanes(page).first();
    await left.getByRole("region", { name: "Terminal screen" }).press("Enter");
    const input = left.getByRole("textbox", { name: "Terminal input" });
    await expect(input).toBeFocused();

    const before = { document: await read(), probes: await probes() };
    await page.keyboard.press(shortcut);
    await expect(visiblePanes(page)).toHaveCount(1);
    await expect(input).toBeFocused();
    await expect(visiblePanes(viewer)).toHaveCount(2);
    await page.screenshot({ path: join(evidenceDir("SIGO-238"), "web-zoom.png") });
    expect(await read()).toEqual(before.document);
    await page.keyboard.press(shortcut);
    await expect(visiblePanes(page)).toHaveCount(2);
    await expect(input).toBeFocused();
    await page.screenshot({ path: join(evidenceDir("SIGO-238"), "web-restored.png") });
    const after = { document: await read(), probes: await probes() };
    expect(after.document).toEqual(before.document);
    expect(after.probes.map(({ pid, keys }) => ({ pid, keys }))).toEqual(
      before.probes.map(({ pid, keys }) => ({ pid, keys })),
    );
    await testInfo.attach("共享文档与两路 PTY", {
      body: JSON.stringify({ before, after }),
      contentType: "application/json",
    });
    await page.keyboard.press(shortcut);
    await expect(visiblePanes(page)).toHaveCount(1);
    const [space] = fixture.value.spaces;
    const [split, otherTab] = space?.tabs ?? [];
    const [right] = split?.root.children?.slice(1) ?? [];
    if (!space || !split || !otherTab || !right) throw new Error("缺少拆分布局数据");
    await fixture.write(before.document.version, {
      spaces: [{ ...space, tabs: [{ ...split, root: right }, otherTab] }],
    });
    await expect(visiblePanes(page).first()).toContainText("layout-right");
    await fixture.write(before.document.version + 1, fixture.value);
    await expect(visiblePanes(page)).toHaveCount(2);
    await expect(visiblePanes(viewer)).toHaveCount(2);
    expect((await read()).version).toBe(before.document.version + 2);

    const removeSharedTab = async () => {
      await closeSplitTab(viewer);
      await expect(page.getByRole("tab", { name: "另一标签" })).toHaveAttribute(
        "aria-selected",
        "true",
      );
    };
    await left.getByRole("region", { name: "Terminal screen" }).press("Enter");
    await expect(input).toBeFocused();
    await page.keyboard.press(shortcut);
    await expect(visiblePanes(page)).toHaveCount(1);
    await removeSharedTab();
    const successor = visiblePanes(page).getByRole("region", { name: "Terminal screen" });
    await expect(successor).toBeFocused();
    expect((await read()).version).toBe(before.document.version + 3);
    expect((await probes()).map(({ pid, keys }) => [pid, keys])).toEqual(
      before.probes.map(({ pid, keys }) => [pid, keys]),
    );
    await fixture.write(before.document.version + 3, fixture.value);
    await tab.click();
    await expect(visiblePanes(page)).toHaveCount(2);
    await left.getByRole("region", { name: "Terminal screen" }).press("Enter");
    await expect(input).toBeFocused();
    await page.keyboard.press(shortcut);
    await expect(visiblePanes(page)).toHaveCount(1);
    const unrelated = page.getByRole("button", { name: "Jump to terminal or Space" });
    await unrelated.focus();
    await removeSharedTab();
    await expect(unrelated).toBeFocused();
    expect((await read()).version).toBe(before.document.version + 5);
  } finally {
    await cleanUp(
      () => second?.close(),
      () => local?.dispose(),
      () => fixture?.core.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

async function paletteAction(page: Page, label: string) {
  await page.getByRole("button", { name: "Jump to terminal or Space" }).click();
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await palette.getByPlaceholder("Search or run a command").fill(label);
  await palette.getByRole("option", { name: new RegExp(`^${label}`) }).click();
}

async function composingEnter(page: Page) {
  return page.evaluate(() =>
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        code: "Enter",
        isComposing: true,
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
}

test("公开布局草稿预览和取消不写共享文档，确认分别写一次，组字仍留在局部", async ({
  page,
}, testInfo) => {
  test.skip(!process.env.SIGO_TEST_HC, "需要隔离的真实 hc");
  test.setTimeout(60_000);
  const root = mkdtempSync("/tmp/sigo-layout-draft-");
  let fixture: Awaited<ReturnType<typeof splitCore>> | undefined;
  let local: Awaited<ReturnType<typeof startLocalEnvironment>> | undefined;
  try {
    fixture = await splitCore(root);
    const { core, read, probes } = fixture;
    local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    const api = await installApiProbe(page, { recordResponses: true });
    await openWorkbench(page, local);
    const editRequests = async () =>
      (await api.requests(LayoutService.method.editLayout.path)).length;
    const start = await read();
    const before = await probes();
    const divider = page.getByRole("separator", { name: "Resize pane" });
    const adjusting = page.getByRole("dialog", { name: "Resize pane" });
    await divider.focus();
    await page.keyboard.press("Enter");
    await expect(adjusting).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await page.setViewportSize({ width: 640, height: 900 });
    await expect(adjusting).toHaveCount(0);
    await expect(page.getByText("Pane size changed. Start the adjustment again.")).toBeVisible();
    expect((await read()).version).toBe(start.version);
    expect(await editRequests()).toBe(0);
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(divider).toBeFocused();
    const geometryNotice = page.locator("[data-sonner-toast]").filter({
      hasText: "Pane size changed. Start the adjustment again.",
    });
    await geometryNotice.getByRole("button", { name: "Close toast" }).click();
    await expect(geometryNotice).toHaveCount(0);

    const tabs = page.getByRole("tablist");
    const split = tabs.getByRole("tab", { name: "拆分", exact: true });
    await split.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Move tab" }).click();
    const moving = page.getByRole("dialog", { name: "Move tab" });
    await expect(moving).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(moving.getByRole("status")).toContainText("tab 2 of");
    await page.screenshot({ path: join(evidenceDir("SIGO-238"), "web-move-preview.png") });
    expect(await composingEnter(page)).toBe(true);
    await expect(moving).toBeVisible();
    expect(await read()).toEqual(start);
    await moving.getByRole("button", { name: "Left" }).focus();
    await page.keyboard.press("Enter");
    await expect(moving.getByRole("status")).toContainText("tab 1 of");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Escape");
    await expect(moving).toHaveCount(0);
    await expect(split).toBeFocused();
    expect(await editRequests()).toBe(0);
    expect(await read()).toEqual(start);
    await paletteAction(page, "Move tab");
    await expect(moving).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await read()).version).toBe(start.version + 1);
    await expect(tabs.getByRole("tab").first()).toHaveText("另一标签");
    await expect(split).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("button", { name: "Jump to terminal or Space" })).toBeFocused();
    expect((await read()).value?.spaces[0]?.tabs.map(({ id }) => id)).toEqual(["other", "split"]);
    expect(await editRequests()).toBe(1);

    await expect(divider).toBeVisible();
    expect((await probes()).map(({ pid, keys }) => [pid, keys])).toEqual(
      before.map(({ pid, keys }) => [pid, keys]),
    );
    await divider.focus();
    await page.keyboard.press("ArrowRight");
    await expect(divider).toHaveAttribute("aria-valuenow", "50");
    await page.keyboard.press("Enter");
    await expect(adjusting).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(adjusting.getByRole("status")).toContainText("55% / 45%");
    await expect(page.locator(".layout-divider")).toHaveAttribute("aria-valuenow", "50");
    await expect(page.locator(".layout-divider-preview")).toBeVisible();
    expect((await read()).version).toBe(start.version + 1);
    await page.screenshot({ path: join(evidenceDir("SIGO-238"), "web-resize-preview.png") });
    await page.keyboard.press("Escape");
    await expect(adjusting).toHaveCount(0);
    await expect(divider).toBeFocused();
    await expect(divider).toHaveAttribute("aria-valuenow", "50");
    expect(await editRequests()).toBe(1);
    await page.keyboard.press("Enter");
    await expect(adjusting).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await read()).version).toBe(start.version + 2);
    await expect(divider).toHaveAttribute("aria-valuenow", "55");
    expect(await editRequests()).toBe(2);
    const resized = (await read()).value?.spaces[0]?.tabs.find(({ id }) => id === "split");
    expect(resized?.root.children?.map(({ id, size }) => [id, size?.weight])).toEqual([
      ["left", expect.closeTo(1.1, 2)],
      ["right", expect.closeTo(0.9, 2)],
    ]);

    await paletteAction(page, "Rename tab");
    const name = page.getByRole("textbox", { name: "Tab name" });
    await expect(name).toBeFocused();
    await name.fill("未提交");
    await page.screenshot({ path: join(evidenceDir("SIGO-238"), "web-rename.png") });
    expect(await composingEnter(page)).toBe(true);
    await expect(name).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(split).toBeFocused();
    expect(await editRequests()).toBe(2);
    await split.dblclick();
    await expect(name).toBeFocused();
    await name.fill("");
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await read()).version).toBe(start.version + 3);
    expect((await read()).value?.spaces[0]?.tabs.find(({ id }) => id === "split")?.name).toBe("");
    // After clearing the name, the tab displays by the primary pane's program (consistent with herdr-app), while focus stays in place.
    await expect(tabs.getByRole("tab").nth(1)).toBeFocused();
    expect(await editRequests()).toBe(3);
    const after = await probes();
    expect(after.map(({ pid, keys }) => [pid, keys])).toEqual(
      before.map(({ pid, keys }) => [pid, keys]),
    );
    await testInfo.attach("布局与隔离 PTY", {
      body: JSON.stringify({
        start,
        final: await read(),
        requests: await editRequests(),
        before,
        after,
      }),
      contentType: "application/json",
    });
  } finally {
    await cleanUp(
      () => local?.dispose(),
      () => fixture?.core.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("真实 CAS 冲突只发送一次，目标离开时撤销草稿且方向键没有到 PTY", async ({
  page,
}, testInfo) => {
  test.skip(!process.env.SIGO_TEST_HC, "需要隔离的真实 hc");
  const root = mkdtempSync("/tmp/sigo-layout-cas-");
  let fixture: Awaited<ReturnType<typeof splitCore>> | undefined;
  let local: Awaited<ReturnType<typeof startLocalEnvironment>> | undefined;
  try {
    const current = await splitCore(root);
    fixture = current;
    const { core, read, probes, write, value } = current;
    local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    const api = await installApiProbe(page, { recordResponses: true });
    await openWorkbench(page, local);
    const before = await probes();
    const editRecords = () => api.requests(LayoutService.method.editLayout.path);
    await api.hold(LayoutService.method.editLayout.path);
    await paletteAction(page, "Move tab");
    const moving = page.getByRole("dialog", { name: "Move tab" });
    await expect(moving).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Enter");
    await expect.poll(() => api.held()).toBe(1);
    const [space] = value.spaces;
    if (!space) throw new Error("缺少 Space");
    await write(1, { spaces: [{ ...space, name: "另一端已改名" }] });
    await api.release();
    await expect.poll(async () => (await editRecords())[0]?.status).toBe(409);
    await expect(page.getByText("Layout changed. Start the adjustment again.")).toBeVisible();
    await page.screenshot({ path: join(evidenceDir("SIGO-238"), "web-conflict.png") });
    expect((await editRecords()).map(({ body }) => (body as { intent: unknown }).intent)).toEqual([
      { kind: "move-tab", spaceId: "layout-space", tabId: "split", index: 1 },
    ]);
    expect((await read()).version).toBe(2);
    await api.reject(LayoutService.method.editLayout.path, 400, { code: "invalid_request" });
    await paletteAction(page, "Move tab");
    await expect(moving).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Enter");
    await expect(page.getByText("Layout change was invalid and not saved.")).toBeVisible();
    await expect.poll(async () => (await editRecords()).length).toBe(2);
    expect((await editRecords())[1]?.status).toBe(400);
    expect((await read()).version).toBe(2);
    await paletteAction(page, "Move tab");
    await expect(moving).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await write(2, { spaces: [{ ...space, tabs: space.tabs.filter(({ id }) => id !== "split") }] });
    await expect(moving).toHaveCount(0);
    await expect(page.getByRole("tab", { name: "另一标签" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(await editRecords()).toHaveLength(2);
    const edits = (await editRecords()).map(({ body }) => (body as { intent: unknown }).intent);
    const after = await probes();
    expect(after.map(({ pid, keys }) => [pid, keys])).toEqual(
      before.map(({ pid, keys }) => [pid, keys]),
    );
    await testInfo.attach("冲突回合与隔离 PTY", {
      body: JSON.stringify({ edits, final: await read(), before, after }),
      contentType: "application/json",
    });
  } finally {
    await cleanUp(
      () => local?.dispose(),
      () => fixture?.core.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

async function writeConcurrentSplit(
  fixture: Awaited<ReturnType<typeof splitCore>>,
  version: number,
) {
  const { write, value } = fixture;
  const [space] = value.spaces;
  const [split, other] = space?.tabs ?? [];
  const [left, right] = split?.root.children ?? [];
  if (!space || !split || !other || !left || !right) throw new Error("缺少拆分布局");
  await write(version, {
    spaces: [
      {
        ...space,
        tabs: [
          {
            ...split,
            root: {
              ...split.root,
              children: [
                { ...left, size: { weight: 1.4 } },
                { ...right, size: { weight: 0.6 } },
              ],
            },
          },
          other,
        ],
      },
    ],
  });
  return { space, split, left, right };
}

test("调整尺寸遇到 409 后必须重新预览，普通布局改动仍可重试", async ({ page }, testInfo) => {
  test.skip(!process.env.SIGO_TEST_HC, "需要隔离的真实 hc");
  const root = mkdtempSync("/tmp/sigo-layout-retry-");
  let fixture: Awaited<ReturnType<typeof splitCore>> | undefined;
  let local: Awaited<ReturnType<typeof startLocalEnvironment>> | undefined;
  try {
    fixture = await splitCore(root);
    const { core, read, probes } = fixture;
    local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    const api = await installApiProbe(page, { recordResponses: true });
    await openWorkbench(page, local);
    const before = await probes();
    const initial = await read();
    const editPath = LayoutService.method.editLayout.path;
    const readEdits = async () =>
      (await api.requests(editPath)).map(({ body }) => layoutEditSchema.parse(body));
    await api.hold(editPath);
    const divider = page.getByRole("separator", { name: "Resize pane" });
    const adjusting = page.getByRole("dialog", { name: "Resize pane" });
    await expect(divider).toHaveAttribute("aria-valuenow", "50");
    await divider.press("Enter");
    await expect(adjusting).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(adjusting.getByRole("status")).toContainText("55% / 45%");
    await page.keyboard.press("Enter");
    await expect.poll(() => api.held()).toBe(1);

    // Another side writes a different split ratio before the stale draft reaches Host daemon.
    const { space, split, left, right } = await writeConcurrentSplit(fixture, initial.version);
    const latest = await read();
    await api.release();
    await expect.poll(async () => (await api.requests(editPath))[0]?.status).toBe(409);
    await expect(
      page.getByText("Layout changed. Start the adjustment again.", { exact: true }).first(),
    ).toBeVisible();
    await expect(adjusting).toHaveCount(0);
    await expect(divider).toHaveAttribute("aria-valuenow", "70");
    await expect(divider).toBeFocused();
    expect(await readEdits()).toEqual([
      expect.objectContaining({
        version: initial.version,
        intent: {
          kind: "resize-split",
          spaceId: space.id,
          tabId: split.id,
          splitId: split.root.id,
          sizes: [
            { id: left.id, weight: expect.closeTo(1.1, 2) },
            { id: right.id, weight: expect.closeTo(0.9, 2) },
          ],
        },
      }),
    ]);
    expect(latest.version).toBe(initial.version + 1);

    const retry = page
      .getByRole("alert")
      .filter({ hasText: "Layout change was not confirmed. Check the layout and terminal status." })
      .getByRole("button", { name: "Retry", exact: true });
    let retryStatus: number | undefined;
    if (await retry.isVisible()) {
      await retry.click();
      await expect.poll(async () => (await api.requests(editPath)).length).toBe(2);
      retryStatus = (await api.requests(editPath))[1]?.status;
    }
    const afterRetry = await read();
    const editsAfterRetry = await readEdits();
    await testInfo.attach("预览冲突与人工重试", {
      body: JSON.stringify({
        socket: core.socketPath,
        edits: editsAfterRetry,
        latest,
        afterRetry,
        retryStatus,
        before,
        probesAfterRetry: await probes(),
      }),
      contentType: "application/json",
    });
    expect(afterRetry, "人工重试后仍应保留并发写入的 70% 布局").toEqual(latest);
    expect(editsAfterRetry).toHaveLength(1);

    await divider.press("Enter");
    await expect(adjusting).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(adjusting.getByRole("status")).toContainText("75% / 25%");
    expect(await read()).toEqual(latest);
    const beforeConfirm = (await api.requests(editPath)).length;
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await api.requests(editPath))[beforeConfirm]?.status).toBe(200);
    await expect(divider).toHaveAttribute("aria-valuenow", "75");
    await expect(divider).toBeFocused();
    const resized = await read();
    expect(resized.version).toBe(latest.version + 1);
    expect((await readEdits())[1]).toMatchObject({
      version: latest.version,
      intent: { kind: "resize-split" },
    });
    expect(
      resized.value?.spaces[0]?.tabs[0]?.root.children?.map(({ size }) => size?.weight),
    ).toEqual([expect.closeTo(1.5, 2), expect.closeTo(0.5, 2)]);

    // Space rename submits via normal layout edit; if it fails, it can still be retried from the original retry entry.
    // Collapse the sidebar so the Space breadcrumb is visible in the tab bar (decision 0055).
    await page.getByRole("button", { name: "Collapse sidebar" }).click();
    await api.reject(editPath, 503, { code: "unavailable" });
    const spaceName = page.getByTitle("Double-click to rename Space");
    await spaceName.dblclick();
    const name = page.getByRole("textbox", { name: "Space name" });
    await name.fill("普通重试");
    const beforeRename = (await api.requests(editPath)).length;
    await name.press("Enter");
    await expect.poll(async () => (await api.requests(editPath))[beforeRename]?.status).toBe(503);
    await expect(retry).toBeVisible();
    expect(await read()).toEqual(resized);
    await retry.click();
    await expect.poll(async () => (await api.requests(editPath)).length).toBe(beforeRename + 2);
    await expect
      .poll(async () => (await api.requests(editPath))[beforeRename + 1]?.status)
      .toBe(200);
    await expect(spaceName).toHaveText("普通重试");
    const final = await read();
    expect(final.version).toBe(resized.version + 1);
    expect(final.value?.spaces[0]?.name).toBe("普通重试");
    const edits = await readEdits();
    expect(edits).toHaveLength(4);
    const after = await probes();
    expect(after.map(({ pid, keys }) => [pid, keys])).toEqual(
      before.map(({ pid, keys }) => [pid, keys]),
    );
    await testInfo.attach("重新确认与普通重试", {
      body: JSON.stringify({ edits, before, after, final }),
      contentType: "application/json",
    });
  } finally {
    await cleanUp(
      () => local?.dispose(),
      () => fixture?.core.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("调整尺寸回执超时后必须重新预览，并发权重保留", async ({ page }, testInfo) => {
  test.skip(!process.env.SIGO_TEST_HC, "需要隔离的真实 hc");
  const root = mkdtempSync("/tmp/sigo-layout-timeout-");
  let fixture: Awaited<ReturnType<typeof splitCore>> | undefined;
  let local: Awaited<ReturnType<typeof startLocalEnvironment>> | undefined;
  try {
    fixture = await splitCore(root);
    const { core, read, probes } = fixture;
    local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    const api = await installApiProbe(page, { recordResponses: true });
    await openWorkbench(page, local);
    const before = await probes();
    const initial = await read();
    const editPath = LayoutService.method.editLayout.path;
    const divider = page.getByRole("separator", { name: "Resize pane" });
    const adjusting = page.getByRole("dialog", { name: "Resize pane" });
    await expect(divider).toHaveAttribute("aria-valuenow", "50");
    await divider.press("Enter");
    await expect(adjusting).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(adjusting.getByRole("status")).toContainText("55% / 45%");

    // Hold Host daemon's real 200 response so the browser keeps waiting for acknowledgement until the production client times out.
    await api.holdReply(editPath);
    await page.keyboard.press("Enter");
    await expect.poll(api.held).toBe(1);
    expect((await api.requests(editPath))[0]?.status).toBe(200);
    const firstWrite = await read();
    expect(firstWrite.version).toBe(initial.version + 1);
    // Request sent without receiving acknowledgement is treated as unknown outcome (SIGO-260): prompt to check the layout first and re-read it without auto-replaying.
    const notice = page.locator("[data-sonner-toast]").filter({
      hasText: "Could not confirm whether the layout was saved. Check the current layout first.",
    });
    await expect(notice).toBeVisible({ timeout: 15_000 });
    expect(await api.held()).toBe(1);
    await api.release();
    await expect(adjusting).toHaveCount(0);
    await expect(divider).toBeFocused();

    await writeConcurrentSplit(fixture, firstWrite.version);
    const latest = await read();
    await expect(divider).toHaveAttribute("aria-valuenow", "70");
    const retry = page
      .getByRole("alert")
      .filter({ hasText: "Layout change was not confirmed. Check the layout and terminal status." })
      .getByRole("button", { name: "Retry", exact: true });
    let retryStatus: number | undefined;
    if (await retry.isVisible()) {
      await retry.click();
      await expect.poll(async () => (await api.requests(editPath)).length).toBe(2);
      retryStatus = (await api.requests(editPath))[1]?.status;
    }
    const afterRetry = await read();
    const after = await probes();
    const edits = (await api.requests(editPath)).map(({ body }) => layoutEditSchema.parse(body));
    await testInfo.attach("真实回执超时与并发权重", {
      body: JSON.stringify({
        socket: core.socketPath,
        edits,
        firstWrite,
        latest,
        afterRetry,
        retryStatus,
        before,
        after,
      }),
      contentType: "application/json",
    });
    expect(afterRetry, "回执超时后不得用旧草稿覆盖版本更新后的 70% 布局").toEqual(latest);
    expect(edits).toHaveLength(1);
    expect(after.map(({ pid, keys }) => [pid, keys])).toEqual(
      before.map(({ pid, keys }) => [pid, keys]),
    );
    // The old draft does not return on its own: resizing requires starting a new preview.
    await expect(adjusting).toHaveCount(0);
  } finally {
    await cleanUp(
      () => local?.dispose(),
      () => fixture?.core.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("macOS Electron 放大组合和原生菜单各执行一次，保留原窗格和进程 @desktop", async () => {
  test.skip(
    process.platform !== "darwin" ||
      process.env.SIGO_TEST_DESKTOP !== "1" ||
      !process.env.SIGO_TEST_HC,
    "需要 macOS Electron 图形会话和隔离的真实 hc",
  );
  const root = mkdtempSync("/tmp/sigo-layout-desktop-");
  let fixture: Awaited<ReturnType<typeof splitCore>> | undefined;
  let app: Awaited<ReturnType<typeof launchDesktop>> | undefined;
  try {
    fixture = await splitCore(root);
    const { core, read, probes } = fixture;
    app = await launchDesktop(root, undefined, { env: { HC_SOCKET: core.socketPath } });
    await app.context().tracing.start({ screenshots: true, snapshots: true, sources: true });
    const page = await app.firstWindow();
    await page.reload();
    await expect(visiblePanes(page)).toHaveCount(2);
    const left = visiblePanes(page).first();
    await left.getByRole("region", { name: "Terminal screen" }).focus();
    await nativeKey(app, "Enter");
    const input = left.getByRole("textbox", { name: "Terminal input" });
    await expect(input).toBeFocused();
    const before = { document: await read(), probes: await probes() };
    await nativeKey(app, "Enter", ["meta", "shift"], 3);
    await expect(visiblePanes(page)).toHaveCount(1);
    await expect(input).toBeFocused();
    await page.screenshot({ path: join(evidenceDir("SIGO-238"), "desktop-zoom.png") });
    const actionState = () =>
      app?.evaluate(({ Menu }) => {
        const item = Menu.getApplicationMenu()?.getMenuItemById("toggle-pane-zoom");
        return { enabled: item?.enabled, accelerator: item?.accelerator ?? null };
      });
    await expect.poll(actionState).toEqual({ enabled: true, accelerator: null });
    await app.evaluate(({ Menu }) =>
      Menu.getApplicationMenu()?.getMenuItemById("toggle-pane-zoom")?.click(),
    );
    await expect(visiblePanes(page)).toHaveCount(2);
    await expect(input).toBeFocused();
    const after = { document: await read(), probes: await probes() };
    expect(after.document).toEqual(before.document);
    expect(after.probes.map(({ pid, keys }) => [pid, keys])).toEqual(
      before.probes.map(({ pid, keys }) => [pid, keys]),
    );
    await test.info().attach("Electron 共享文档与 PTY", {
      body: JSON.stringify({ before, after }),
      contentType: "application/json",
    });
  } finally {
    await cleanUp(
      () => app?.context().tracing.stop({ path: test.info().outputPath("electron-trace.zip") }),
      async () => {
        if (!app) return;
        const desktop = app;
        await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close());
        await expect.poll(() => desktop.windows().length).toBe(0);
      },
      () => app?.close(),
      () => fixture?.core.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
