import { mkdtempSync, rmSync } from "node:fs";
import { basename, join } from "node:path";

import { expect, test as base, type Page } from "@playwright/test";

import {
  captureScreen,
  cleanUp,
  seedSinglePaneSpace,
  readProbe,
  startCore,
} from "./core-fixture.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";
import { localTakes, startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";
import {
  openWorkbenchTerminal,
  terminalCanvas,
  terminalShareUrl,
  waitForScene,
} from "./scene-fixture.ts";
import { shapeSecureInboxRelay, useRelayProxy } from "./secure-inbox-relay-proxy.ts";
import { calibratedExitKey } from "./terminal-keyboard-fixture.ts";

// Observing, Take control, and layout in the browser workbench. Browser-centric scenarios hit the Local workbench (`sigo start` local page + isolated core,
// Local owner identity, ADR-0014); revocation, Relay access, and disconnect recovery use a real Host daemon linked to an account via `sigo login`,
// with the browser opening the computer through Relay's E2E-encrypted tunnel (same path as production).

/** Open this computer via Relay as the account owner. */
async function openComputer(linked: LinkedEnvironment, page: Page, href = linked.remoteHref) {
  await linked.signIn(page);
  await page.goto(href);
}

/** Open the Local workbench as the Local owner (one shared local session per BrowserContext). */
async function openLocal(local: LocalEnvironment, page: Page, href = local.href) {
  await local.signIn(page);
  await page.goto(href);
}

/**
 * `defer` registers a cleanup step that runs in fixture teardown, newest first. Playwright still runs fixture teardown after a
 * test times out, while a `finally` in a hung test body never runs, so Host daemon and core processes registered here cannot leak.
 */
const test = base.extend<{ defer: (step: () => unknown) => void }>({
  // oxlint-disable-next-line no-empty-pattern -- Playwright reads fixture dependencies from the destructuring pattern.
  defer: async ({}, use) => {
    const steps: (() => unknown)[] = [];
    await use((step) => {
      steps.push(step);
    });
    await cleanUp(...steps.toReversed());
  },
});

test.setTimeout(120_000);

test("撤销设备关闭已打开的终端流，其他设备和 core 继续工作", async ({ page, browser }) => {
  const root = mkdtempSync("/tmp/hb-rv-");
  const other = await browser.newContext();
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let linked: LinkedEnvironment | undefined;
  try {
    core = await startCore(join(root, "core"), "revocation-probe");
    linked = await startLinkedEnvironment({ browser, root, coreSocket: core.socketPath });
    const revoked = await other.newPage();
    const revokedScreen = await captureScreen(revoked);
    for (const device of [page, revoked]) await openComputer(linked, device);
    const link = revoked.getByRole("link", { name: "revocation-probe" });
    const terminalUrl = (await terminalShareUrl(revoked, link)).href;
    await link.click();
    const peek = (target: Page) => target.getByRole("dialog", { name: "revocation-probe peek" });
    await waitForScene(revoked, {
      until: "painted",
      target: peek(revoked),
      read: revokedScreen,
      text: "KEYS[]",
    });
    const retained = await page.context().newPage();
    const retainedScreen = await captureScreen(retained);
    await openComputer(linked, retained, terminalUrl);
    await waitForScene(retained, {
      until: "painted",
      target: peek(retained),
      read: retainedScreen,
      text: "KEYS[]",
    });
    await linked.confirmDevices(page, revoked, retained);
    const before = core.monitor && (await readProbe(core.monitor));

    // The signed-in Web footer opens Settings. Account and devices is available from the Settings account card.
    const footer = page.getByLabel("Footer");
    await expect(footer.getByRole("button", { name: "Add phone" })).toHaveCount(0);
    await expect(footer.getByRole("link", { name: /Account and devices/ })).toHaveCount(0);
    await footer.getByRole("link", { name: /^Settings/ }).click();
    await expect(page.getByRole("heading", { name: "Appearance" })).toBeVisible();
    const settingsNav = page.getByRole("navigation", { name: "Settings" });
    await expect(settingsNav.getByRole("link", { name: "Appearance" })).toBeVisible();
    await expect(settingsNav.getByRole("link", { name: /Account/ })).toBeVisible();
    await expect(settingsNav.getByRole("link", { name: "General" })).toHaveCount(0);
    await page.getByRole("button", { name: "Close settings" }).click();
    await expect(page.getByRole("link", { name: "revocation-probe" })).toBeVisible();

    await footer.getByRole("link", { name: /^Settings/ }).click();
    await page.locator('[data-slot="settings-account-card"]').click();
    await expect(page.getByText("This browser", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Revoke", exact: true }).click();
    await page
      .getByRole("alertdialog", { name: /^Revoke / })
      .getByRole("button", { name: "Revoke device" })
      .click();
    await expect(page.getByRole("button", { name: "Revoke", exact: true })).toHaveCount(0);
    await expect(
      revoked.getByRole("heading", { name: "Could not open this computer" }),
    ).toBeVisible();
    await expect(revoked.locator("canvas")).toHaveCount(0);
    await revoked.reload();
    await expect(revoked.getByText("revoked on this computer")).toBeVisible();
    await revoked.getByRole("button", { name: "Reconnect" }).click();
    await expect(revoked.getByText("revoked on this computer")).toBeVisible();

    await page.getByRole("button", { name: "Close settings" }).click();
    await expect(page.getByRole("link", { name: "revocation-probe" })).toBeVisible();
    core.update("r");
    await expect.poll(() => retainedScreen(terminalCanvas(peek(retained)))).toContain("KEYS[72]");
    // Same process and delivered keys; PTY size follows the pane holding input control (ADR-0016), and pane height changes reflow so grid is not compared.
    if (core.monitor && before) {
      const monitor = core.monitor;
      await expect
        .poll(async () => {
          const { pid, keys } = await readProbe(monitor);
          return { pid, keys };
        })
        .toEqual({ pid: before.pid, keys: "72" });
    }
    await expect(
      retained.getByRole("region", { name: "Terminal screen" }).locator("canvas"),
    ).toBeVisible();
    await expect(retained.getByRole("alert")).toHaveCount(0);
    // AccessSession is stored per tab: signing out in this page does not affect observing in another page of the same browser.
    await footer.getByRole("link", { name: /^Settings/ }).click();
    await page.locator('[data-slot="settings-account-card"]').click();
    await page.getByRole("button", { name: "Sign out of this computer" }).click();
    await expect(page.getByRole("heading", { name: "Signed out of this computer" })).toBeVisible();
    core.update("s");
    await expect.poll(() => retainedScreen(terminalCanvas(peek(retained)))).toContain("KEYS[7273]");
  } finally {
    await other.close();
    await linked?.dispose();
    try {
      await core?.stop();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("深链接打开正确的 t7，窄屏查看和刷新都保留同一程序", async ({ page }) => {
  const root = mkdtempSync("/tmp/hb-ob-");
  const cores: Awaited<ReturnType<typeof startCore>>[] = [];
  let local: LocalEnvironment | undefined;
  try {
    const a = await startCore(join(root, basename(root) + "-a"), "probe-a");
    cores.push(a);
    const b = await startCore(join(root, basename(root) + "-b"), "probe-b");
    cores.push(b);
    let before: Awaited<ReturnType<typeof readProbe>> | undefined;
    const monitor = b.monitor;
    if (monitor) {
      await expect
        .poll(async () =>
          readProbe(monitor).then(
            () => true,
            () => false,
          ),
        )
        .toBe(true);
      before = await readProbe(monitor);
    }
    a.update("a");
    b.update("b");

    local = await startLocalEnvironment({
      root,
      coreSocket: a.socketPath,
      coreSockets: [b.socketPath],
    });
    const { origin } = local;
    const screen = await captureScreen(page);
    await openLocal(local, page);
    const linkA = page.getByRole("link", { name: "probe-a" });
    const linkB = page.getByRole("link", { name: "probe-b" });
    await expect(linkA).toBeVisible();
    await expect(linkB).toBeVisible();

    const pathA = new URL((await linkA.getAttribute("href")) ?? "", origin);
    const pathB = new URL((await linkB.getAttribute("href")) ?? "", origin);
    // Terminal link points to `/computers/<environment id>/terminals/<core id>/<terminal address>` under the computer's workbench (ADR-0011).
    const terminalPath = /^\/computers\/([^/]+)\/terminals\/([^/]+)\/([^/]+)$/;
    const [, environmentId, coreA, addressA] = terminalPath.exec(pathA.pathname) ?? [];
    const [, environmentB, coreB, addressB] = terminalPath.exec(pathB.pathname) ?? [];
    expect(environmentId).toBe(local.environmentId);
    expect(environmentB).toBe(environmentId);
    expect(coreA).toBeTruthy();
    expect(coreB).toBeTruthy();
    expect(coreA).not.toBe(coreB);
    expect(addressA).toBe("t7");
    expect(addressB).toBe("t7");

    const peekA = page.getByRole("dialog", { name: "probe-a peek", exact: true });
    const peekB = page.getByRole("dialog", { name: "probe-b peek", exact: true });
    const readB = () => screen(terminalCanvas(peekB));
    await openWorkbenchTerminal(page, linkA, peekA);
    await expect(peekA.getByRole("textbox", { name: "Terminal input" })).toBeFocused();
    await expect.poll(() => screen(terminalCanvas(peekA))).toContain("KEYS[61]");
    await page.goto(pathB.href);
    await expect(page).toHaveURL((url) => url.pathname === `/computers/${environmentId}`);
    await expect(peekB.getByRole("textbox", { name: "Terminal input" })).toBeFocused();
    await expect.poll(readB).toContain("KEYS[62]");
    await page.setViewportSize({ width: 360, height: 720 });
    // Observing Peek stays inside the narrow viewport and scrolls the original grid internally; the process and keys stay intact.
    const output = peekB.getByRole("region", { name: "Terminal screen" });
    await expect
      .poll(() => output.evaluate((element) => element.scrollWidth > element.clientWidth))
      .toBe(true);
    await expect.poll(async () => (await peekB.boundingBox())?.width ?? 0).toBeLessThanOrEqual(360);
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      .toBe(true);
    const sameProgram = async (keys: string) => {
      if (!monitor || !before) return;
      const { pid, keys: received } = await readProbe(monitor);
      expect({ pid, keys: received }).toEqual({ pid: before.pid, keys });
    };
    await sameProgram("62");
    b.update("c");
    await expect.poll(readB).toContain("KEYS[6263]");
    await sameProgram("6263");
    await page.reload();
    await expect(peekB).toHaveCount(0);
    await page.goto(pathB.href);
    await expect.poll(readB).toContain("KEYS[6263]");
    await sameProgram("6263");

    // Terminal URL pointing to a nonexistent core or terminal: shows a navigable error state without opening a terminal stream.
    for (const pathname of [
      `/computers/${environmentId}/terminals/missing-core/t7`,
      `/computers/${environmentId}/terminals/${coreB}/t99`,
    ]) {
      const stale = new URL(pathB);
      stale.pathname = pathname;
      await page.goto(stale.href);
      await expect(page.getByRole("alert")).toContainText("Terminal link is no longer valid");
      await expect(page.locator(".terminal-peek")).toHaveCount(0);
      await expect(page.getByRole("link", { name: "Back to workbench" })).toBeVisible();
    }
    await page.goto(pathB.href);
    await expect.poll(readB).toContain("KEYS[6263]");
  } finally {
    await local?.dispose();
    try {
      await Promise.all(cores.map((core) => core.stop()));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

/** Request sequence of interest for Seam B: Take control (with dimensions) and input commands. */
interface SentRequest {
  kind: "control" | "data" | "resize";
  grid?: { cols: number; rows: number };
}

/**
 * Row and column of the single input element (IME candidate anchor), computed from its offset relative to the canvas and cell size.
 * Cell size is canvas dimensions divided by core-reported cols x rows (pane header grid), without reading view internals.
 */
async function caretCell(page: Page) {
  const label = await page.locator('[data-slot="pane-grid"]').first().getAttribute("aria-label");
  const [, cols, rows] = /^(\d+) columns, (\d+) rows$/.exec(label ?? "") ?? [];
  if (!cols || !rows) return undefined;
  return page.evaluate(
    ([cols, rows]) => {
      const input = document.activeElement;
      const canvas = input?.closest(".terminal-viewport")?.querySelector("canvas");
      if (!input || !canvas) return undefined;
      const box = canvas.getBoundingClientRect();
      const caret = input.getBoundingClientRect();
      return {
        col: Math.round((caret.left - box.left) / (box.width / cols)),
        row: Math.round((caret.top - box.top) / (box.height / rows)),
      };
    },
    [Number(cols), Number(rows)] as const,
  );
}

test("直接在终端里输入：中文候选回车和 Web 退出键不进终端，粘贴与右键不回归", async ({ page }) => {
  const root = mkdtempSync("/tmp/hb-rr-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let local: LocalEnvironment | undefined;
  try {
    core = await startCore(join(root, "core"), "reconnect-probe");
    await seedSinglePaneSpace(core.socketPath);
    local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    const screen = await captureScreen(page);
    // Input and Take control go over the data channel (in the Worker) to Host daemon (ADR-0028): Take control reads test-build instrumentation,
    // while bytes reaching core are verified via fixture / probe.
    /** Take-control events sent by the page over the data channel, in send order. */
    const terminalRequests = async () =>
      (await localTakes(page)).map(({ cols, rows }): SentRequest => ({
        kind: "control",
        grid: { cols, rows },
      }));
    await openLocal(local, page);
    await page.getByRole("link", { name: "reconnect-probe" }).click();
    await expect.poll(screen).toContain("KEYS[]");
    // Take control on open at this pane's dimensions (ADR-0016): expect one initial control request with page size, then inspect subsequent ones.
    await expect
      .poll(async () => (await terminalRequests()).map(({ kind }) => kind))
      .toEqual(["control"]);
    const opened = (await terminalRequests())[0]?.grid;
    const afterOpen = async () => (await terminalRequests()).slice(1);
    // Desktop and Web have no reply draft box (retained only on mobile).
    await expect(page.getByRole("textbox", { name: "Reply draft" })).toHaveCount(0);
    const output = page.getByRole("region", { name: "Terminal screen" });
    await output.press("Enter");
    await expect(output).not.toBeFocused();
    // Seam B (SIGO-153): candidate anchor (the single input element) tracks the program's cursor. After printing `KEYS[]`, cursor is at row 0, col 6.
    await expect.poll(() => caretCell(page)).toEqual({ col: 6, row: 0 });
    const gridBefore = core.monitor ? (await readProbe(core.monitor)).grid : undefined;
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.imeSetComposition", {
      text: "nihao",
      selectionStart: 5,
      selectionEnd: 5,
    });
    // Composition is not input: sends no request, keeps PTY dimensions, sends no bytes. Preedit text is drawn at the cursor by the Rust renderer
    // (SIGO-185 GPU preedit layer, covered in renderer tests), no longer as DOM text; here we only verify the anchor stays at the cursor cell.
    await expect.poll(() => caretCell(page)).toEqual({ col: 6, row: 0 });
    // Absence is not proved by waiting: after committing below, the only new request is the text, so any request sent during composition would precede it.
    // This immediate check just gives a clearer failure message early.
    expect(await afterOpen()).toEqual([]);
    if (core.monitor) expect((await readProbe(core.monitor)).grid).toEqual(gridBefore);
    const candidateEnter = {
      key: "Enter",
      code: "Enter",
      windowsVirtualKeyCode: 229,
    };
    await cdp.send("Input.dispatchKeyEvent", {
      ...candidateEnter,
      type: "rawKeyDown",
    });
    await cdp.send("Input.insertText", { text: "你好" });
    await cdp.send("Input.dispatchKeyEvent", {
      ...candidateEnter,
      type: "keyUp",
    });
    // Candidate-selection Enter does not enter the terminal; only the committed text does.
    await expect.poll(screen).toContain("KEYS[e4bda0e5a5bd]");
    // Already holds input control: committing does not re-take control and only sends the committed CJK text at the open-time PTY size.
    expect(await afterOpen()).toEqual([]);
    expect((await core.probe()).keys).toBe("e4bda0e5a5bd");
    expect(opened).toBeDefined();
    if (core.monitor) {
      const probed = await readProbe(core.monitor);
      expect(probed.keys).toBe("e4bda0e5a5bd");
      expect(probed.grid).toEqual([opened?.cols, opened?.rows]);
    }
    // After the program redraws, the cursor sits after `KEYS[e4bda0e5a5bd]` at row 0, col 18, and the candidate anchor follows.
    await expect.poll(() => caretCell(page)).toEqual({ col: 18, row: 0 });

    // Input flows sequentially over the data channel without per-message acks (channel drop triggers disconnect handling), so there is no "delivery uncertain" state.
    await page.keyboard.press("Enter");
    await expect.poll(screen).toContain("KEYS[e4bda0e5a5bd0d]");
    // Program outputs on its own (disconnect recovery is verified in the Relay test below).
    core.update("d");
    await expect.poll(screen).toContain("KEYS[e4bda0e5a5bd0d64]");
    if (core.monitor) expect((await readProbe(core.monitor)).keys).toBe("e4bda0e5a5bd0d64");

    await output.press("Enter");
    await page.keyboard.type("q");
    await expect.poll(screen).toContain("KEYS[e4bda0e5a5bd0d6471]");

    await output.press("Enter");
    await page.keyboard.type("x");
    await page.keyboard.press("Control+c");
    await expect.poll(screen).toContain("KEYS[e4bda0e5a5bd0d64717803]");
    // Plain Escape and Ctrl+D are still handled by the terminal.
    for (const key of ["Escape", "Control+d"]) await page.keyboard.press(key);
    await page.keyboard.press("Control+j");
    await expect.poll(screen).toContain("KEYS[e4bda0e5a5bd0d647178031b040a]");
    await page.keyboard.press(calibratedExitKey);
    await expect(output).toBeFocused();

    // Paste non-regression: Enter returns to terminal, and pasted text arrives verbatim (probe has bracketed paste disabled, so no wrapper sequences).
    await output.press("Enter");
    await page.evaluate((text) => {
      const data = new DataTransfer();
      data.setData("text/plain", text);
      document.activeElement?.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
      );
    }, "粘");
    await expect.poll(screen).toContain("KEYS[e4bda0e5a5bd0d647178031b040ae7b298]");
    // Dismissing the normal Pane context menu returns to the terminal input and its cursor anchor.
    await output.locator("canvas").click({ button: "right", position: { x: 40, y: 40 } });
    const menu = page.getByRole("menu");
    await expect(menu).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(output.getByRole("textbox", { name: "Terminal input" })).toBeFocused();
    await page.keyboard.type("y");
    await expect.poll(screen).toContain("KEYS[e4bda0e5a5bd0d647178031b040ae7b29879]");
    await expect.poll(() => caretCell(page)).toEqual({ col: 42, row: 0 });
    if (core.monitor) {
      expect((await readProbe(core.monitor)).keys).toBe("e4bda0e5a5bd0d647178031b040ae7b29879");
    }
  } finally {
    await local?.dispose();
    try {
      await core?.stop();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("Host and Secure channel interruption recover on the original Terminal", async ({
  page,
  browser,
}) => {
  const root = mkdtempSync("/tmp/hb-rr-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let linked: LinkedEnvironment | undefined;
  let relay: Awaited<ReturnType<typeof shapeSecureInboxRelay>> | undefined;
  try {
    core = await startCore(join(root, "core"), "reconnect-probe");
    await seedSinglePaneSpace(core.socketPath);
    linked = await startLinkedEnvironment({ browser, root, coreSocket: core.socketPath });
    relay = await shapeSecureInboxRelay(linked.site.service.relayOrigin, 0);
    await useRelayProxy(page, linked.site.service.origin, relay);
    // Input reaches the isolated PTY through the Secure channel.
    const screen = await captureScreen(page);
    await openComputer(linked, page);
    await page.getByRole("link", { name: "reconnect-probe" }).click();
    await expect.poll(screen).toContain("KEYS[]");
    const reconnect = page.getByRole("button", { name: "Reconnect terminal" });
    const output = page.getByRole("region", { name: "Terminal screen" });
    await output.press("Enter");
    await page.keyboard.type("a");
    await expect.poll(screen).toContain("KEYS[61]");
    const before = await core.probe();

    await linked.hostDaemon.stop();
    const transport = page.locator(
      '[data-slot="workbench-connection-banner"][data-scope="client_transport"]',
    );
    await expect(transport).toBeVisible({ timeout: 30_000 });
    await expect(transport).toHaveText(/^Reconnecting/u);
    await expect(output.locator("canvas")).toHaveCount(1);
    await expect(page.locator('[data-slot="pane-lost-bar"]')).toHaveCount(0);
    await expect(reconnect).toHaveCount(0);

    await linked.restartHostDaemon();
    core.update("d");
    await expect(transport).toHaveCount(0, { timeout: 45_000 });
    await expect.poll(screen).toContain("KEYS[6164]");
    expect((await core.probe()).keys).toBe("6164");
    if (core.monitor) {
      const after = await readProbe(core.monitor);
      expect(after.keys).toBe("6164");
      console.log("真实断线探针", after);
    }

    // Wait for fresh output on the recovered transport before entering input mode.
    await expect(page.getByRole("button", { name: "Create", exact: true })).toBeEnabled({
      timeout: 20_000,
    });
    core.update("r");
    await expect.poll(screen).toContain("KEYS[616472]");
    await expect(output).not.toHaveAttribute("data-recovery-gated", "true", { timeout: 15_000 });
    await output.press("Enter");
    const input = output.getByRole("textbox", { name: "Terminal input" });
    await expect(input).toBeFocused();
    await input.press("q");
    await expect.poll(screen).toContain("KEYS[61647271]");

    const previous = relay.flights.at(-1);
    expect(previous).toBeDefined();
    relay.drop();
    await expect(transport).toBeVisible({ timeout: 30_000 });
    relay.restore();
    await expect.poll(() => relay?.flights.at(-1)).not.toBe(previous);
    await expect(transport).toHaveCount(0, { timeout: 45_000 });
    await expect(output.locator("canvas")).toHaveCount(1, { timeout: 15_000 });
    core.update("s");
    await expect.poll(screen).toContain("KEYS[6164727173]");
    await expect(output).not.toHaveAttribute("data-recovery-gated", "true", { timeout: 15_000 });
    await output.press("Enter");
    await expect(input).toBeFocused();
    await input.press("z");
    await expect.poll(screen).toContain("KEYS[61647271737a]");
    expect(await core.probe()).toMatchObject({
      keys: "61647271737a",
      ...(before.pid && { pid: before.pid }),
    });
  } finally {
    await relay?.close();
    await linked?.dispose();
    try {
      await core?.stop();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("组合中的退出键不退回视口：Chromium 与 Safari 的事件顺序", async ({ page }) => {
  const root = mkdtempSync("/tmp/hb-se-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let local: LocalEnvironment | undefined;
  try {
    core = await startCore(join(root, "core"), "escape-probe");
    await seedSinglePaneSpace(core.socketPath);
    local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    const screen = await captureScreen(page);
    await openLocal(local, page);
    await page.getByRole("link", { name: "escape-probe" }).click();
    await expect.poll(screen).toContain("KEYS[]");
    const output = page.getByRole("region", { name: "Terminal screen" });
    await output.press("Enter");
    await expect(output).not.toBeFocused();

    // Chromium: keydown consumed by IME during composition carries isComposing and keyCode 229.
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.imeSetComposition", { text: "ni", selectionStart: 2, selectionEnd: 2 });
    const imeEscape = { key: "F12", code: "F12", windowsVirtualKeyCode: 229, modifiers: 10 };
    await cdp.send("Input.dispatchKeyEvent", { ...imeEscape, type: "rawKeyDown" });
    await cdp.send("Input.dispatchKeyEvent", { ...imeEscape, type: "keyUp" });
    // Then commit a character. If the exit key moved focus back to the viewport, this character would not reach the terminal.
    await cdp.send("Input.insertText", { text: "你" });
    await expect.poll(screen).toContain("KEYS[e4bda0]");
    await expect(output).not.toBeFocused();

    // Simulate Safari marking an IME-intercepted key with keyCode 229 even after compositionend.
    const stayed = await page.evaluate(() => {
      const input = document.activeElement;
      if (!input) return false;
      input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" }));
      input.dispatchEvent(new CompositionEvent("compositionupdate", { bubbles: true, data: "ni" }));
      input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "" }));
      input.dispatchEvent(
        new KeyboardEvent("keydown", {
          bubbles: true,
          cancelable: true,
          key: "F12",
          code: "F12",
          keyCode: 229,
          ctrlKey: true,
          shiftKey: true,
          isComposing: false,
        }),
      );
      return document.activeElement === input;
    });
    expect(stayed).toBe(true);

    // Outside composition, the calibrated exit shortcut returns focus to the viewport as expected.
    await page.keyboard.press(calibratedExitKey);
    await expect(output).toBeFocused();
  } finally {
    await local?.dispose();
    try {
      await core?.stop();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("全屏程序里滚轮与点击不接管：未持有输入权时不发请求，持有后照常上报", async ({
  page,
  browser,
}) => {
  const root = mkdtempSync("/tmp/hb-wh-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let local: LocalEnvironment | undefined;
  let other: Page | undefined;
  try {
    // Probe enters alt screen and enables SGR mouse reporting like vim.
    core = await startCore(join(root, "core"), "wheel-probe", undefined, { mode: "fullscreen" });
    await seedSinglePaneSpace(core.socketPath);
    local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    const screen = await captureScreen(page);
    // Take control goes over the data channel and reads test-build instrumentation; keys and mouse are encoded on this page, verified via fixture / probe.
    const terminalRequests = async () => (await localTakes(page)).map(() => "control");
    const keys = async () => (await core?.probe())?.keys ?? "";
    await openLocal(local, page);
    await page.getByRole("link", { name: "wheel-probe" }).click();
    await expect.poll(screen).toContain("KEYS[]");
    // Take control on open at this pane's dimensions (ADR-0016). Another device opens next and takes the size, returning this page to Observing;
    // only check requests after that handoff.
    await expect.poll(terminalRequests).toEqual(["control"]);
    other = await browser.newPage({ viewport: { width: 640, height: 720 } });
    await openLocal(local, other);
    await other.getByRole("link", { name: "wheel-probe" }).click();
    const otherTakes = async () => (await localTakes(other!)).map((grid) => ({ grid }));
    await expect.poll(async () => (await otherTakes()).length).toBe(1);
    await expect(page.locator('[data-slot="pane-other-input"]')).toContainText("just typed");
    const afterHandoff = async () => (await terminalRequests()).slice(1);
    const taken = (await otherTakes()).at(-1);
    if (!taken) throw new Error("另一台设备没有接管");
    const { grid } = taken;
    const gridBefore = [grid.cols, grid.rows];
    await expect.poll(async () => (await core!.probe()).grid).toEqual(gridBefore);
    const canvas = page.getByRole("region", { name: "Terminal screen" }).locator("canvas");
    const position = { x: 40, y: 40 };
    // Target the canvas after layout settles because the takeover banner moves it.
    await canvas.hover({ position });
    await page.mouse.wheel(0, -200);
    await canvas.click({ position });
    if (core.monitor) expect((await readProbe(core.monitor)).grid).toEqual(gridBefore);

    // Barrier: type a key next. The page processes events in order, so if wheel or click triggered Take control or sent bytes, they would precede this key;
    // seeing exactly one Take control and only this key proves wheel and click neither took control nor sent bytes.
    await page.keyboard.type("z");
    await expect.poll(screen).toContain("KEYS[7a]");
    expect(await afterHandoff()).toEqual(["control"]);
    expect(await keys()).toBe("7a");

    // Once this client holds input control, wheel events encode into mouse reports for the program as usual (SGR, button 64 = up, hex of `\x1b[<64;`).
    // Takeover dismisses TakeoverBanner and shifts the canvas up; re-target the canvas before wheeling.
    await canvas.hover({ position });
    await page.mouse.wheel(0, -200);
    await expect.poll(keys).toMatch(/^7a1b5b3c36343b/);
    expect(await afterHandoff()).toEqual(["control"]);
  } finally {
    await other?.close();
    await local?.dispose();
    try {
      await core?.stop();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

// SIGO-193: Local VT parses OSC 8 link spans and identifies the full link by its target.
test("终端里的 OSC 8 链接：⌘ / Ctrl + 点击打开，普通点击不打开", async ({ page }) => {
  const root = mkdtempSync("/tmp/hb-ln-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let local: LocalEnvironment | undefined;
  try {
    // Probe draws an OSC 8 link "docs" -> https://sigo.example/doc on the second line.
    core = await startCore(join(root, "core"), "link-probe", undefined, { mode: "link" });
    await seedSinglePaneSpace(core.socketPath);
    local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    const screen = await captureScreen(page);
    await openLocal(local, page);
    await page.getByRole("link", { name: "link-probe" }).click();
    await expect.poll(screen).toContain("docs");
    // Real core's snapshot for new subscribers strips OSC 8 (leaving plain text), so trigger a Redraw so the link arrives on the live stream.
    core.update("x");
    await expect.poll(screen).toContain("KEYS[78]");
    await page.evaluate(() => {
      const opened: string[] = [];
      Object.assign(window, { sigoOpened: opened });
      window.open = (url) => {
        opened.push(String(url));
        return null;
      };
    });
    const opened = () =>
      page.evaluate(() => (window as unknown as { sigoOpened: string[] }).sigoOpened);
    const label = await page.locator('[data-slot="pane-grid"]').first().getAttribute("aria-label");
    const [, cols, rows] = /^(\d+) columns, (\d+) rows$/.exec(label ?? "") ?? [];
    const box = await page
      .getByRole("region", { name: "Terminal screen" })
      .locator("canvas")
      .boundingBox();
    if (!box || !cols || !rows) throw new Error("终端画布没有布局");
    // Center of cell at row 1, col 1 inside "docs".
    const x = box.x + (1.5 * box.width) / Number(cols);
    const y = box.y + (1.5 * box.height) / Number(rows);

    await page.mouse.click(x, y);
    expect(await opened()).toEqual([]);
    // Use Cmd on macOS (Ctrl+left-click is context click on macOS), Ctrl elsewhere.
    const modifier = process.platform === "darwin" ? "Meta" : "Control";
    await page.keyboard.down(modifier);
    await page.mouse.click(x, y);
    await page.keyboard.up(modifier);
    expect(await opened()).toEqual(["https://sigo.example/doc"]);
  } finally {
    await local?.dispose();
    try {
      await core?.stop();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

/** Bounding boxes of pane viewports on the page in DOM order. */
