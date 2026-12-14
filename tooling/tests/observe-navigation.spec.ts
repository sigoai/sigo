import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { hostname } from "node:os";
import { basename, join } from "node:path";

import { expect, type Page } from "@playwright/test";

import { normalizeComputerName } from "../../contexts/environment/src/contract.ts";
import { signInAs } from "./account-fixture.ts";
import { installApiProbe, pageAccessSession } from "./api-probe.ts";
import {
  captureScreen,
  coreRpc,
  layoutRpc,
  seedSinglePaneSpace,
  readProbe,
  startCore,
} from "./core-fixture.ts";
import { environmentRequest } from "./environment-client.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";
import {
  layoutSettled,
  openComputer,
  openLocal,
  paneBoxes,
  paneFont,
  paneMenu,
  placeOf,
  redirectOf,
  panes,
  setPaneFont,
  test,
} from "./observe-fixture.ts";
import { openDeviceRecords } from "./records-channel.ts";
import { openWorkbenchTerminal, terminalShareUrl } from "./scene-fixture.ts";

// Observing, Take control, and layout in the browser workbench. Browser-centric scenarios hit the Local workbench (`sigo start` local page + isolated core,
// Local owner identity, ADR-0014); revocation, Relay access, and disconnect recovery use a real Host daemon linked to an account via `sigo login`,
// with the browser opening the computer through Relay's E2E-encrypted tunnel (same path as production).

test("Web 分屏键只在终端输入焦点生效并创建右侧窗格", async ({ page }) => {
  const root = mkdtempSync("/tmp/hb-split-key-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let local: LocalEnvironment | undefined;
  try {
    const directory = join(root, "project", "nested");
    mkdirSync(directory, { recursive: true });
    const cwd = realpathSync(directory);
    core = await startCore(join(root, "core"), "probe", undefined, {
      extraTerminals: [{ name: "split-key-probe", cwd }],
    });
    const [terminal] = core.extraAddresses;
    if (!terminal) throw new Error("缺少源终端。");
    local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    await openLocal(local, page);
    const value = {
      spaces: [
        {
          id: "sp-key",
          name: "Split Key",
          folder: "",
          tabs: [
            {
              id: "tb-key",
              name: "Main",
              root: {
                type: "row",
                id: "tb-key",
                children: [{ id: "p-key", type: "block", content: { terminal } }],
              },
            },
          ],
        },
      ],
    };
    expect((await layoutRpc(core.socketPath, "doc.set", { version: 0, value })).result).toEqual({
      version: 1,
    });
    const output = page.getByRole("region", { name: "Terminal screen" });
    await expect(output).toBeVisible();
    const press = async () =>
      page.evaluate(() => {
        const apple = /Mac|iPhone|iPad/.test(navigator.userAgent);
        const event = new KeyboardEvent("keydown", {
          key: apple ? "d" : "O",
          code: apple ? "KeyD" : "KeyO",
          metaKey: apple,
          ctrlKey: !apple,
          shiftKey: !apple,
          bubbles: true,
          cancelable: true,
        });
        return document.activeElement?.dispatchEvent(event);
      });
    await page.getByRole("button", { name: "New terminal", exact: true }).focus();
    expect(await press()).toBe(true);
    await expect(page.getByRole("dialog", { name: "New terminal" })).toHaveCount(0);
    await output.press("Enter");
    await expect(page.locator("[data-terminal-input-active]")).toHaveCount(1);
    expect(await press()).toBe(false);
    await expect(page.getByRole("dialog", { name: "New terminal" })).toHaveCount(0);
    await expect(output).toHaveCount(2);
    await expect(output.last()).toHaveAttribute("data-terminal-input-active", "true");
    await expect(panes(page).last().getByRole("textbox", { name: "Terminal input" })).toBeFocused();
    const snapshot = await layoutRpc(core.socketPath, "doc.get");
    expect(snapshot.result).toMatchObject({
      value: {
        spaces: [
          {
            id: "sp-key",
            tabs: [
              {
                id: "tb-key",
                root: {
                  children: [
                    {
                      type: "row",
                      children: [
                        { id: "p-key", content: { terminal } },
                        { type: "block", content: { terminal: expect.any(String) } },
                      ],
                    },
                  ],
                },
              },
            ],
          },
        ],
      },
    });
    const created =
      snapshot.result.value.spaces[0].tabs[0].root.children[0].children[1].content.terminal;
    expect(created).not.toBe(terminal);
    expect(await coreRpc(core.socketPath, "terminal.get", { terminal: created })).toMatchObject({
      result: { state: "live", cwd, argv: [expect.any(String), "-l"] },
    });
  } finally {
    await local?.dispose();
    try {
      await core?.stop();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("两个浏览器共享空间：标签栏拆分、窗格菜单关闭，关掉后可从侧栏找回同一程序", async ({
  page,
  browser,
}) => {
  const root = mkdtempSync("/tmp/hb-layout-");
  const phone = await browser.newPage({
    viewport: { width: 360, height: 800 },
  });
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let local: LocalEnvironment | undefined;
  try {
    core = await startCore(join(root, basename(root)), "layout-probe");
    local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    for (const client of [page, phone]) {
      await openLocal(local, client);
      await expect(client.getByRole("link", { name: "layout-probe" })).toBeVisible();
    }
    // Creating a Space lives on sidebar `+` (SIGO-101): here we write directly into core's layout.
    const href = await page.getByRole("link", { name: "layout-probe" }).getAttribute("href");
    // Terminal link `/computers/<environment id>/terminals/<core id>/<terminal address>`: last segment is the terminal address.
    const terminal = new URL(href ?? "", local.href).pathname.split("/").at(-1);
    if (!terminal) throw new Error("侧栏链接缺少终端地址。");
    const pane = { id: "p-eng", type: "block", content: { terminal } };
    const value = {
      spaces: [
        {
          id: "sp-eng",
          name: "Engineering",
          folder: "",
          tabs: [
            { id: "tb-eng", name: "Main", root: { type: "row", id: "tb-eng", children: [pane] } },
          ],
        },
      ],
    };
    expect((await layoutRpc(core.socketPath, "doc.set", { version: 0, value })).result).toEqual({
      version: 1,
    });
    for (const client of [page, phone])
      await expect(client.getByRole("region", { name: "Terminal screen" })).toHaveCount(1, {
        timeout: 10_000,
      });
    const before = core.monitor ? await readProbe(core.monitor) : undefined;

    // Split from pane menu targets the pane and places a new terminal in the new pane; the other browser sees the same layout.
    await paneMenu(panes(page).first(), "Split right");
    await expect(page.getByRole("dialog", { name: "New terminal" })).toHaveCount(0);
    await expect(phone.getByRole("region", { name: "Terminal screen" })).toHaveCount(2, {
      timeout: 10_000,
    });
    await paneMenu(panes(phone).first(), "Close pane");
    await expect(page.getByRole("region", { name: "Terminal screen" })).toHaveCount(1, {
      timeout: 10_000,
    });
    // Context menu shares the same items as `...`.
    await panes(phone).first().click({ button: "right" });
    await phone.getByRole("menuitem", { name: "Close pane" }).click();
    await expect(page.getByRole("button", { name: "Engineering", exact: true })).toHaveCount(0, {
      timeout: 10_000,
    });
    await page.getByRole("link", { name: "layout-probe" }).click();
    await expect(page.getByRole("region", { name: "Terminal screen" })).toBeVisible();
    // Same process, no lost keys; size follows the most recently observed pane (ADR-0016), and pane remount re-takes control so grid is not compared.
    if (core.monitor && before) {
      const { pid, keys } = await readProbe(core.monitor);
      expect({ pid, keys }).toEqual({ pid: before.pid, keys: before.keys });
    }
  } finally {
    await phone.close();
    await local?.dispose();
    try {
      await core?.stop();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("布局冲突重放有效修改，手机经窗格菜单独立展开并记住字号，刷新默认原字号", async ({
  page,
  browser,
  defer,
}) => {
  const root = mkdtempSync("/tmp/hb-layout-");
  defer(() => rmSync(root, { recursive: true, force: true }));
  const phone = await browser.newPage({
    viewport: { width: 360, height: 800 },
  });
  defer(() => phone.close());
  const core = await startCore(join(root, basename(root)), "layout-probe");
  defer(() => core.stop());
  const existingPane = {
    id: "p-first",
    type: "block",
    content: { terminal: "t7", futureContent: ["keep"] },
    size: { weight: 2, futureSize: true },
    futurePane: 42,
  };
  const stalePane = {
    id: "p-stale",
    type: "block",
    content: { terminal: "t99999" },
  };
  const futurePane = {
    id: "p-future",
    type: "future-pane",
    content: ["keep"],
  };
  const existingTab = {
    id: "tb-first",
    name: "Review",
    futureTab: ["keep"],
    root: {
      type: "row",
      id: "tb-first",
      children: [existingPane, stalePane, futurePane],
      futureRoot: true,
    },
  };
  const existingSpace = {
    id: "sp-first",
    name: "Engineering",
    folder: "",
    tabs: [existingTab],
    futureSpace: true,
  };
  const value = {
    spaces: [existingSpace],
    futureLayout: { version: 2 },
    ["__proto__"]: { keep: true },
  };
  expect((await layoutRpc(core.socketPath, "doc.set", { version: 0, value })).result).toEqual({
    version: 1,
  });

  const local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
  defer(() => local.dispose());
  const desktopScreen = await captureScreen(page);
  const phoneScreen = await captureScreen(phone);
  const phoneProbe = await installApiProbe(phone);
  // This test verifies layout and pane memory only: treat both windows as background/unobserved so neither takes control at its own size (ADR-0016);
  // PTY keeps core's initial size and narrow panes scroll horizontally as expected.
  for (const client of [page, phone])
    await client.addInitScript(() => {
      Document.prototype.hasFocus = () => false;
    });
  await page.setViewportSize({ width: 1280, height: 900 });
  for (const client of [page, phone]) {
    await openLocal(local, client);
    await expect(client.getByText("Terminal unavailable (t99999)")).toBeVisible();
  }
  const before = core.monitor ? await readProbe(core.monitor) : undefined;

  // Pin the submission order of two devices on the same version rather than relying on overlapping requests: hold phone's edit on the page first.
  // Both sides split the focused pane (the first pane p-first when none has been clicked).
  const editPath = "/api/layout/edit";
  const lastEdit = async () =>
    (await phoneProbe.requests(editPath)).at(-1)?.body as { version: number } | undefined;
  await phoneProbe.hold(editPath);
  await paneMenu(panes(phone).first(), "Split down");
  try {
    await expect.poll(phoneProbe.held).toBe(1);
    expect((await lastEdit())?.version).toBe(1);
    await paneMenu(panes(page).first(), "Split right");
    // Once desktop's edit is written to core (version 2), release phone: the held request must go out within the page's request timeout (10 s),
    // without waiting for the new pane to render (with real core, new terminals enter the directory on the next refresh; after release both sides see 3 panes).
    await expect
      .poll(async () => (await layoutRpc(core.socketPath, "doc.get")).result.version)
      .toBe(2);
  } finally {
    await phoneProbe.release();
  }
  // Version 1 edit collides with version 2: page replays on the fresh snapshot and submits at version 2.
  await expect.poll(async () => (await lastEdit())?.version, { timeout: 20_000 }).toBe(2);
  for (const client of [page, phone])
    await expect(client.getByRole("region", { name: "Terminal screen" })).toHaveCount(3, {
      timeout: 10_000,
    });
  const afterConflict = (await layoutRpc(core.socketPath, "doc.get")).result;
  // Two new panes each host a newly launched terminal (fixture numbers from t8 upward), not the existing t7.
  const newTerminal = expect.stringMatching(/^t(?!7$)\d+$/);
  // The held version-1 submission gets a direct conflict from the environment without launching a terminal, and launches only on replay: 2 total.
  if (core.runs) expect(core.runs.map(({ argv }) => argv?.slice(1))).toEqual([["-l"], ["-l"]]);
  expect(Object.hasOwn(afterConflict.value, "__proto__")).toBe(true);
  expect(afterConflict.value["__proto__"]).toEqual({ keep: true });
  expect(afterConflict).toMatchObject({
    version: 3,
    value: {
      futureLayout: value.futureLayout,
      spaces: [
        {
          ...existingSpace,
          tabs: [
            {
              ...existingTab,
              root: {
                ...existingTab.root,
                children: [
                  {
                    type: "row",
                    children: [
                      {
                        type: "column",
                        children: [existingPane, { content: { terminal: newTerminal } }],
                      },
                      { content: { terminal: newTerminal } },
                    ],
                  },
                  stalePane,
                  futurePane,
                ],
              },
            },
          ],
        },
      ],
    },
  });

  const desktopPanes = page.getByRole("region", { name: "Terminal screen" });
  // Seeing 3 panes does not mean desktop has finished laying out replayed version 3: wait until the vertically stacked column appears
  // (a pane below the first pane in the same column) and positions stop changing across two frames before recording the baseline.
  await expect
    .poll(async () => {
      const boxes = await paneBoxes(desktopPanes);
      return boxes.some((top) =>
        boxes.some((below) => Math.abs(below.x - top.x) < 1 && below.y > top.y + 1),
      );
    })
    .toBe(true);
  await expect.poll(() => layoutSettled(page, desktopPanes)).toBe(true);
  const left = await desktopPanes.first().boundingBox();
  const right = await desktopPanes.last().boundingBox();
  if (!left || !right) throw new Error("Both desktop panes should be visible.");
  expect(right.x).toBeGreaterThan(left.x);

  await expect(phone.getByRole("tab", { name: "Review" })).toHaveAttribute("aria-selected", "true");
  await paneMenu(panes(phone).first(), "Zoom pane");
  const phoneOutput = phone.getByRole("region", { name: "Terminal screen" });
  await expect(phoneOutput).toHaveCount(1);
  if (core.writeOutput) {
    const readPhone = () => phoneScreen(phoneOutput.locator("canvas"));
    const readDesktop = () => desktopScreen(desktopPanes.first().locator("canvas"));
    const lines = Array.from(
      { length: 60 },
      (_, index) => `HISTORY-${index.toString().padStart(2, "0")}`,
    );
    core.writeOutput("\x1b[2J\x1b[H" + lines.join("\r\n"));
    await expect.poll(readPhone).toContain("HISTORY-59");
    await phoneOutput.hover();
    await phone.mouse.wheel(0, -2000);
    await expect.poll(readPhone).toContain("HISTORY-00");
    core.writeOutput("\r\nNEW-OUTPUT");
    await expect.poll(readDesktop).toContain("NEW-OUTPUT");
    expect(await readPhone()).toContain("HISTORY-00");
  }
  // The phone stacks the sidebar above the panes, and its terminal rows follow the directory stream, which can trail the layout.
  // A row arriving while the pane menu is open pushes the menu down under the pointer, so wait for both new terminals first.
  // The protocol fixture (`core.runs` set) never lists launched terminals in its directory, so no row can arrive late there.
  const [column, split] = afterConflict.value.spaces[0].tabs[0].root.children[0].children;
  if (!core.runs)
    for (const address of [column.children[1].content.terminal, split.content.terminal])
      await expect(
        phone.locator(`[data-slot="sidebar-inbox"] a[href$="/${address}"]`),
      ).toBeVisible();
  await setPaneFont(panes(phone).first(), "18 px");
  // Narrow viewport preserves the configured font size and allows panning when content exceeds local viewport width.
  await expect
    .poll(() => phoneOutput.evaluate((output) => output.scrollWidth - output.clientWidth))
    .toBeGreaterThan(0);
  await paneMenu(panes(phone).first(), "Restore split");
  await expect(phone.getByRole("region", { name: "Terminal screen" })).toHaveCount(3);
  // Panes without a custom font size follow appearance.
  expect(await paneFont(panes(phone).nth(1))).toBe("14 px");
  expect(await paneFont(panes(phone).first())).toBe("18 px");
  expect(await paneFont(panes(page).first())).toBe("14 px");
  expect(await desktopPanes.first().boundingBox()).toEqual(left);
  expect(await desktopPanes.last().boundingBox()).toEqual(right);
  expect(await desktopPanes.first().evaluate((output) => output.scrollLeft)).toBe(0);

  await phone.reload();
  await expect(phone.getByRole("region", { name: "Terminal screen" })).toHaveCount(3, {
    timeout: 20_000,
  });
  expect(await paneFont(panes(phone).first())).toBe("18 px");
  await expect
    .poll(() =>
      phone
        .getByRole("region", { name: "Terminal screen" })
        .first()
        .evaluate((output) => output.scrollLeft),
    )
    .toBe(0);

  // Switching a customized pane back to "Follow appearance": changing appearance font size scales the pane canvas accordingly and persists across reload.
  await setPaneFont(panes(phone).first(), "Follow appearance (14 px)");
  expect(await paneFont(panes(phone).first())).toBe("14 px");
  const phoneCanvas = phone
    .getByRole("region", { name: "Terminal screen" })
    .first()
    .locator("canvas");
  const canvasWidth = () =>
    phoneCanvas.evaluate((element) => Number.parseFloat(element.style.width));
  await expect.poll(canvasWidth).toBeGreaterThan(0);
  const following = await canvasWidth();
  // phone is an isolated browser.newPage() context that cannot open a second same-origin tab: write storage and dispatch the storage event another window would get.
  await phone.evaluate(() => {
    const key = "sigo:appearance";
    const newValue = JSON.stringify({ terminalFontSize: 20 });
    localStorage.setItem(key, newValue);
    window.dispatchEvent(new StorageEvent("storage", { key, newValue, storageArea: localStorage }));
  });
  await expect.poll(canvasWidth).toBeGreaterThan(following * 1.2);
  await phone.reload();
  await expect(phone.getByRole("region", { name: "Terminal screen" })).toHaveCount(3, {
    timeout: 20_000,
  });
  expect(await paneFont(panes(phone).first())).toBe("20 px");
  expect((await layoutRpc(core.socketPath, "doc.get")).result.version).toBe(3);
  // Hold phone's split of the stale pane (click first to focus it) while desktop closes that pane via the pane menu: phone's edit becomes stale.
  const stale = (device: Page) =>
    panes(device).filter({ hasText: "Terminal unavailable (t99999)" });
  await stale(phone).click();
  await phoneProbe.hold(editPath);
  await paneMenu(stale(phone), "Split down");
  try {
    await expect.poll(phoneProbe.held).toBe(1);
    expect((await lastEdit())?.version).toBe(3);
    await paneMenu(stale(page), "Close pane");
    await expect(page.getByText("Terminal unavailable (t99999)")).toHaveCount(0);
  } finally {
    await phoneProbe.release();
  }
  // Environment detects the target pane is gone, reports failure, and opens no terminal.
  await expect(
    phone.getByText("The pane to split changed. Please try again.", { exact: true }),
  ).toBeVisible();
  await expect(phone.getByRole("region", { name: "Terminal screen" })).toHaveCount(3);
  if (core.runs) expect(core.runs).toHaveLength(2);
  expect((await layoutRpc(core.socketPath, "doc.get")).result.version).toBe(4);

  // G2 tab operations write back to layout and sync to the other device: desktop double-clicks to rename and drags to reorder; mobile closes via context menu.
  const current = (await layoutRpc(core.socketPath, "doc.get")).result;
  const notes = {
    id: "tb-notes",
    name: "Notes",
    root: { type: "row", id: "tb-notes", children: [{ ...stalePane, id: "p-notes" }] },
  };
  current.value.spaces[0].tabs.push(notes);
  expect(
    (await layoutRpc(core.socketPath, "doc.set", { version: 4, value: current.value })).result,
  ).toEqual({ version: 5 });
  const tabsOf = (device: Page) =>
    device.getByRole("tablist", { name: "Engineering tabs" }).getByRole("tab");
  for (const device of [page, phone])
    await expect(tabsOf(device)).toHaveText(["Review", "Notes"], { timeout: 10_000 });
  await expect(page.getByRole("tablist", { name: "Engineering tabs" })).toBeVisible();
  await expect(tabsOf(page).first()).toHaveAttribute("data-status", "idle");
  await tabsOf(page).filter({ hasText: "Review" }).dblclick();
  await page.getByLabel("Tab name").fill("评审");
  await page.getByLabel("Tab name").press("Enter");
  await expect(tabsOf(phone)).toHaveText(["评审", "Notes"], { timeout: 10_000 });
  await tabsOf(page)
    .filter({ hasText: "Notes" })
    .dragTo(tabsOf(page).filter({ hasText: "评审" }));
  await expect(tabsOf(phone)).toHaveText(["Notes", "评审"], { timeout: 10_000 });
  await tabsOf(phone).filter({ hasText: "评审" }).click({ button: "right" });
  await phone.getByRole("menuitem", { name: "Close tab" }).click();
  await expect(tabsOf(page)).toHaveText(["Notes"], { timeout: 10_000 });
  const afterTabs = (await layoutRpc(core.socketPath, "doc.get")).result;
  expect(afterTabs.version).toBe(8);
  expect(afterTabs.value.spaces[0].tabs.map(({ id }: { id: string }) => id)).toEqual(["tb-notes"]);
  expect(afterTabs.value.futureLayout).toEqual(value.futureLayout);
  // Cmd+W on Web is reserved for the browser to close the tab: omit that shortcut from the pane menu.
  await panes(page).first().getByRole("button", { name: "Pane menu" }).click();
  await expect(page.getByRole("menuitem", { name: "Close pane" })).toHaveText(
    "Close pane (keep running)",
  );
  await page.keyboard.press("Escape");
  if (core.monitor) expect(await readProbe(core.monitor)).toEqual(before);
});

test("账号用户经中继打开电脑：代签凭据接入、观察接管、断线恢复并失去被撤销的访问", async ({
  page,
  browser,
}) => {
  test.setTimeout(90_000);
  const root = mkdtempSync(join(process.env.TMPDIR ?? "/tmp", "sigo-relay-"));
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let linked: LinkedEnvironment | undefined;
  const other = await browser.newContext();
  const untrusted = await browser.newContext();

  try {
    core = await startCore(join(root, "core"), "relay-probe");
    await seedSinglePaneSpace(core.socketPath);
    // Environment links to the account via `sigo login`; Host daemon answers Relay challenges using the environment key with no shared secret.
    linked = await startLinkedEnvironment({ browser, root, coreSocket: core.socketPath });
    const { site, owner: account } = linked;
    const { service } = site;
    await linked.signIn(page);
    const localOrigin = await linked.hostDaemon.origin;
    async function environments() {
      const response = await fetch(new URL("/v1/account/environments", service.origin), {
        headers: { Authorization: `Bearer ${account.sessionToken}` },
      });
      const body = (await response.json()) as { environments: { id: string; online: boolean }[] };
      return body.environments;
    }
    await expect
      .poll(async () => (await environments())[0]?.online, { timeout: 15_000 })
      .toBe(true);
    const environmentId = (await environments())[0]?.id ?? "";
    const remoteHref = new URL(site.entry);
    remoteHref.pathname = `/computers/${environmentId}`;

    const direct = await other.newPage();
    const directScreen = await captureScreen(direct);
    const remoteScreen = await captureScreen(page);

    const relayFrames: Buffer[] = [];
    const relayRequests: Buffer[] = [];
    const relaySocketOrigin = service.relayOrigin.origin.replace(/^http/, "ws");
    page.on("websocket", (socket) => {
      if (!socket.url().startsWith(relaySocketOrigin + "/")) return;
      socket.on("framereceived", ({ payload }) => relayFrames.push(Buffer.from(payload)));
      socket.on("framesent", ({ payload }) => relayRequests.push(Buffer.from(payload)));
    });
    let grantRequests = 0;
    page.on("request", (request) => {
      if (request.method() === "POST" && new URL(request.url()).pathname.endsWith("/grant"))
        grantRequests++;
    });
    // Verify the remote workbench does not fall back to Host daemon's local listener.
    await page.route(`${localOrigin}/**`, (request) => request.abort());

    // Another trusted browser opens first as the control peer that will later revoke this page.
    await openComputer(linked, direct);
    await direct.getByRole("link", { name: "relay-probe" }).click();
    await expect.poll(directScreen).toContain("KEYS[]");

    // Sign in -> My computers -> Open: new device joins via a Service-issued grant.
    await page.goto(site.entry);
    await page
      .getByRole("listitem", { name: normalizeComputerName(hostname()) })
      .getByRole("link")
      .click();
    const remoteLink = page.getByRole("link", { name: "relay-probe", exact: true });
    const terminalUrl = (await terminalShareUrl(page, remoteLink)).href;
    await openWorkbenchTerminal(
      page,
      remoteLink,
      page.getByRole("region", { name: "relay-probe", exact: true }),
    );
    await expect.poll(remoteScreen).toContain("KEYS[]");
    expect(grantRequests).toBe(1);
    // Take control on open at this pane's dimensions (ADR-0016); keys are delivered directly.
    await page.getByRole("region", { name: "Terminal screen" }).press("Enter");
    await page.keyboard.type("a");
    await page.keyboard.press("Enter");
    await expect.poll(remoteScreen).toContain("KEYS[610d]");
    await expect.poll(directScreen).toContain("KEYS[610d]");
    const running = core.monitor && (await readProbe(core.monitor));
    if (core.monitor && running) {
      // After Take control, PTY dimensions follow the remote browser: shrink viewport and verify the probe reads a smaller real PTY.
      const monitor = core.monitor;
      await page.setViewportSize({ width: 480, height: 520 });
      await expect
        .poll(async () => {
          const { grid } = await readProbe(monitor);
          return grid[0] < running.grid[0] && grid[1] < running.grid[1];
        })
        .toBe(true);
      console.log("跨网接管探针", running, await readProbe(monitor));
    }
    const resized = core.monitor && (await readProbe(core.monitor));

    let offline: Awaited<ReturnType<typeof readProbe>> | undefined;
    const pane = page.locator('[data-layout-pane="probe-pane"]');
    const canvas = pane.getByRole("region", { name: "Terminal screen" }).locator("canvas");
    const transport = page.locator(
      '[data-slot="workbench-connection-banner"][data-scope="client_transport"]',
    );
    await service.restart(async () => {
      await expect(transport).toBeVisible({ timeout: 30_000 });
      await expect(transport).toHaveText(/^Reconnecting/u);
      await expect(canvas).toHaveCount(1);
      await expect(page.locator('[data-slot="pane-lost-bar"]')).toHaveCount(0);
      // Both browsers disconnect while Relay is down, while core keeps running normally.
      core?.update("z");
      offline = core?.monitor ? await readProbe(core.monitor) : undefined;
      if (resized && offline) {
        expect(offline.pid).toBe(resized.pid);
        expect(offline.keys).toBe("610d7a");
      }
    });
    await expect
      .poll(async () => (await environments())[0]?.online, { timeout: 15_000 })
      .toBe(true);
    await expect(transport).toHaveCount(0, { timeout: 45_000 });
    await expect.poll(() => remoteScreen(canvas)).toContain("KEYS[610d7a]");
    await expect(page.getByRole("button", { name: "Take control", exact: true })).toHaveCount(0);
    await expect(page.locator('[data-slot="pane-grid"]')).toBeVisible();
    // After recovery, same process and no replayed keys; reconnecting pane re-takes dimensions (ADR-0016), so grid is not compared.
    if (core.monitor && offline) {
      const { pid, keys } = await readProbe(core.monitor);
      expect({ pid, keys }).toEqual({ pid: offline.pid, keys: offline.keys });
    }

    // Relay sees ciphertext only: neither terminal bytes nor AccessSession appear in plaintext in browser<->Relay WebSocket frames.
    const accessSession = await page.evaluate(
      () =>
        Object.entries(sessionStorage).find(([key]) => key.startsWith("sigo-relay-session:"))?.[1],
    );
    expect(accessSession).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(relayFrames.length).toBeGreaterThan(0);
    expect(relayRequests.length).toBeGreaterThan(0);
    const captured = Buffer.concat([...relayFrames, ...relayRequests]);
    for (const plaintext of ["KEYS[", "S0VZU1s", accessSession ?? ""])
      expect(captured.indexOf(plaintext)).toBe(-1);

    // Trusted device reopens later: connects directly with its device key without requesting another grant.
    await page
      .getByLabel("Footer")
      .getByRole("link", { name: /^Settings/ })
      .click();
    await page.locator('[data-slot="settings-account-card"]').click();
    await page.getByRole("button", { name: "Sign out of this computer" }).click();
    await expect(page.getByRole("heading", { name: "Signed out of this computer" })).toBeVisible();
    await page.getByRole("button", { name: "Reconnect" }).click();
    await expect(page.getByRole("tablist")).toBeVisible();
    await page.goto(terminalUrl);
    await expect.poll(remoteScreen).toContain("KEYS[610d7a]");
    expect(grantRequests).toBe(1);

    // Deep-link access control: an unauthenticated browser cannot see terminals via a deep link; the environment workbench is a protected route and redirects to login
    // with the original URL (path + search); without a session in the tunnel, an observe challenge is rejected.
    const deepLink = new URL(terminalUrl);
    const coreId = /^\/computers\/[^/]+\/terminals\/([^/]+)\/t7$/.exec(deepLink.pathname)?.[1];
    expect(coreId).toBeTruthy();
    const anonymous = await browser.newPage();
    try {
      await anonymous.goto(deepLink.href);
      await expect(anonymous.getByRole("heading", { name: "Sign in to Sigo" })).toBeVisible();
      expect(new URL(anonymous.url()).pathname).toBe("/login");
      expect(redirectOf(anonymous.url(), deepLink.origin)).toEqual(placeOf(deepLink.href));
      await expect(anonymous.locator("canvas")).toHaveCount(0);
      expect(
        (await environmentRequest(linked.target, "/api/challenge", { purpose: "observe" }, null))
          .status,
      ).toBe(401);
    } finally {
      await anonymous.close();
    }
    // Forging a key-possession proof with this page's AccessSession still cannot open a data channel.
    const pageSession = (await pageAccessSession(page)) ?? null;
    const challenge = await environmentRequest(
      linked.target,
      "/api/challenge",
      { purpose: "observe" },
      pageSession,
    );
    expect(challenge.status).toBe(200);
    const { challenge: token } = challenge.body as { challenge: string };
    const forgery = await openDeviceRecords(linked.target, null, pageSession, {
      challenge: token,
      key: { kty: "EC", crv: "P-256", x: "A".repeat(43), y: "A".repeat(43) },
      signature: "A".repeat(86),
    });
    expect(forgery.status).not.toBe(200);
    expect(forgery.channel).toBeUndefined();
    // Environment id is a path segment: an invalid id redirects to "My computers" instead of being treated as a stale terminal link.
    const badComputer = new URL(deepLink);
    badComputer.pathname = "/computers/missing-environment";
    await page.goto(badComputer.href);
    await expect(page.getByRole("heading", { name: "My computers" })).toBeVisible();
    expect(new URL(page.url()).pathname).toBe("/");
    // Validly formatted environment id not in this account (user stories 8, 9): explains the computer is not in the account and returns to "My computers" without a blank screen.
    const strangerComputer = new URL(deepLink);
    strangerComputer.pathname = "/computers/0a9b8c7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d";
    await page.goto(strangerComputer.href);
    await expect(page.getByRole("heading", { name: "Could not open this computer" })).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByText("This computer is not in your account")).toBeVisible();
    await expect(page.locator("canvas")).toHaveCount(0);
    await page.getByRole("link", { name: "Back to My computers" }).click();
    await expect(page.getByRole("heading", { name: "My computers" })).toBeVisible();
    expect(new URL(page.url()).pathname).toBe("/");
    await page.goto(terminalUrl);
    await expect.poll(remoteScreen).toContain("KEYS[610d7a]");
    expect(grantRequests).toBe(1);

    // Tamper with the environment greeting forwarded by Relay: handshake fails and terminals remain hidden.
    const tampered = await untrusted.newPage();
    await signInAs(tampered, service, account.sessionToken);
    await tampered.routeWebSocket(`${relaySocketOrigin}/**`, (socket) => {
      const server = socket.connectToServer();
      server.onMessage((message) => {
        const forged = Buffer.from(message);
        const last = forged.length - 1;
        forged[last] = (forged[last] ?? 0) ^ 1;
        socket.send(forged);
      });
    });
    await tampered.goto(remoteHref.href);
    await expect(
      tampered.getByRole("heading", { name: "Could not reach this computer" }),
    ).toBeVisible();
    await expect(tampered.locator("canvas")).toHaveCount(0);

    // Replay old request ciphertext on a new handshake: environment must reject it.
    const oldRequest = relayRequests[0];
    if (!oldRequest) throw new Error("Missing relay request capture.");
    const replayed = await browser.newContext();
    try {
      const device = await replayed.newPage();
      await signInAs(device, service, account.sessionToken);
      await device.routeWebSocket(`${relaySocketOrigin}/**`, (socket) => {
        const server = socket.connectToServer();
        socket.onMessage(() => server.send(oldRequest));
      });
      await device.goto(remoteHref.href);
      await expect(
        device.getByRole("heading", { name: "Could not reach this computer" }),
      ).toBeVisible();
    } finally {
      await replayed.close();
    }

    // After local revocation, the remote browser loses access immediately and the account can no longer delegate grants for it.
    await direct
      .getByLabel("Footer")
      .getByRole("link", { name: /^Settings/ })
      .click();
    await direct.locator('[data-slot="settings-account-card"]').click();
    await direct.getByRole("button", { name: "Revoke", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Could not open this computer" })).toBeVisible();
    await expect(page.getByText("revoked on this computer")).toBeVisible();
    await expect(page.locator("canvas")).toHaveCount(0);
    await page.getByRole("button", { name: "Reconnect" }).click();
    await expect(page.getByText("revoked on this computer")).toBeVisible();
    // Settings overlay sits over the terminal page: closing it and returning to the workbench to reopen the terminal shows the current screen.
    await direct.getByRole("button", { name: "Close settings" }).click();
    await direct.goto(direct.url().replace(/\/terminals\/[^?]*/, ""));
    await direct.getByRole("link", { name: "relay-probe" }).click();
    await expect.poll(directScreen).toContain("KEYS[610d7a]");
  } finally {
    await Promise.allSettled([other.close(), untrusted.close(), linked?.dispose(), core?.stop()]);
    rmSync(root, { recursive: true, force: true });
  }
});
