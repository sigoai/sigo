import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { hostname } from "node:os";
import { basename, join } from "node:path";

import { expect, test as base, type Locator, type Page } from "@playwright/test";

import { normalizeComputerName } from "../../contexts/environment/src/contract.ts";
import { signInAs } from "./account-fixture.ts";
import { installApiProbe, pageAccessSession } from "./api-probe.ts";
import {
  captureScreen,
  cleanUp,
  coreRpc,
  layoutRpc,
  seedSinglePaneSpace,
  readProbe,
  startCore,
} from "./core-fixture.ts";
import { environmentRequest } from "./environment-client.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";
import { localTakes, startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";
import { openDeviceRecords } from "./records-channel.ts";
import {
  openWorkbenchTerminal,
  terminalCanvas,
  terminalShareUrl,
  waitForScene,
} from "./scene-fixture.ts";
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

/** URL pathname and search params (compared as key/value pairs regardless of encoding). */
function placeOf(href: string) {
  const url = new URL(href);
  return { pathname: url.pathname, search: Object.fromEntries(url.searchParams) };
}

/** In-app target pointed to by `redirect` on the login URL. */
function redirectOf(loginHref: string, origin: string) {
  const redirect = new URL(loginHref).searchParams.get("redirect");
  expect(redirect).toBeTruthy();
  return placeOf(new URL(redirect ?? "", origin).href);
}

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
    const revokedSession = (await pageAccessSession(revoked)) ?? null;
    const before = core.monitor && (await readProbe(core.monitor));

    // Footer: Web omits "Add phone"; gear opens Settings dialog (Appearance and Account and devices only); avatar opens Account and devices.
    const footer = page.getByLabel("Footer");
    await expect(footer.getByRole("button", { name: "Add phone" })).toHaveCount(0);
    await footer.getByRole("link", { name: "Settings" }).click();
    await expect(page.getByRole("heading", { name: "Appearance" })).toBeVisible();
    const settingsNav = page.getByRole("navigation", { name: "Settings" });
    await expect(settingsNav.getByRole("link", { name: "Appearance" })).toBeVisible();
    await expect(settingsNav.getByRole("link", { name: /Account$/ })).toBeVisible();
    await expect(settingsNav.getByRole("link", { name: "General" })).toHaveCount(0);
    await page.getByRole("button", { name: "Close settings" }).click();
    await expect(page.getByRole("link", { name: "revocation-probe" })).toBeVisible();

    await page.getByRole("link", { name: /Account and devices/ }).click();
    await expect(page.getByText("This browser", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Revoke", exact: true }).click();
    await expect(page.getByRole("button", { name: "Revoke", exact: true })).toHaveCount(0);
    await expect(
      revoked.getByRole("heading", { name: "Could not open this computer" }),
    ).toBeVisible();
    await expect(revoked.locator("canvas")).toHaveCount(0);
    expect(
      (
        await environmentRequest(
          linked.target,
          "/api/challenge",
          { purpose: "observe" },
          revokedSession,
        )
      ).status,
    ).toBe(401);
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
    await page.getByRole("link", { name: /Account and devices/ }).click();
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
    // Observing Peek fits the original grid without overflowing; the process and keys stay intact.
    const output = peekB.getByRole("region", { name: "Terminal screen" });
    await expect
      .poll(() => output.evaluate((element) => element.scrollWidth > element.clientWidth))
      .toBe(false);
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

test("Relay interruption recovers automatically and ending the session allows Terminal reconnect", async ({
  page,
  browser,
}) => {
  const root = mkdtempSync("/tmp/hb-rr-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let linked: LinkedEnvironment | undefined;
  try {
    core = await startCore(join(root, "core"), "reconnect-probe");
    await seedSinglePaneSpace(core.socketPath);
    linked = await startLinkedEnvironment({ browser, root, coreSocket: core.socketPath });
    // Input over Relay travels through the data-channel tunnel (SIGO-293); bytes reaching core are verified via fixture / probe.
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
    await expect(page.getByRole("button", { name: "Scratch", exact: true })).toBeEnabled({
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

    // End the access session from outside the page. The browser must replace it and keep the original PTY.
    const session = await pageAccessSession(page);
    expect(session).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect((await environmentRequest(linked.target, "/api/logout", {}, session)).status).toBe(200);
    await expect
      .poll(
        async () => {
          const current = await pageAccessSession(page);
          return current && current !== session ? current : undefined;
        },
        { timeout: 30_000 },
      )
      .toMatch(/^[A-Za-z0-9_-]{43}$/);
    await expect(transport).toHaveCount(0, { timeout: 45_000 });
    await expect(page.getByRole("button", { name: "Scratch", exact: true })).toBeEnabled({
      timeout: 20_000,
    });
    const retry = page
      .locator('[data-slot="workbench-connection-banner"][data-scope="pane_stream"]')
      .getByRole("button", { name: "Retry", exact: true });
    await expect(retry).toBeVisible({ timeout: 15_000 });
    await expect(output.locator("canvas")).toHaveCount(0);
    await retry.click();
    await expect(retry).toHaveCount(0);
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
async function paneBoxes(regions: Locator) {
  return regions.evaluateAll((nodes) =>
    nodes.map((node) => {
      const rect = node.getBoundingClientRect();
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    }),
  );
}

/** Re-read after two frames; unchanged pane positions mean layout has settled. */
async function layoutSettled(page: Page, regions: Locator) {
  const before = JSON.stringify(await paneBoxes(regions));
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  return JSON.stringify(await paneBoxes(regions)) === before;
}

/** Open the pane's `...` menu and click an item. */
async function paneMenu(pane: Locator, item: string) {
  await pane.getByRole("button", { name: "Pane menu" }).click();
  await pane.page().getByRole("menuitem", { name: item }).click();
}

/** Effective size checked in the pane's "Font size" menu. */
async function paneFont(pane: Locator) {
  const page = pane.page();
  await pane.getByRole("button", { name: "Pane menu" }).click();
  await page.getByRole("menuitem", { name: "Font size" }).hover();
  // Checked radio item in the Font size submenu; ignore the "Terminal | Conversation" view radio in the main menu.
  const checked = page
    .getByRole("menu", { name: "Font size" })
    .locator('[role="menuitemradio"][aria-checked="true"]');
  const text = (await checked.textContent())?.trim() ?? "";
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  return text;
}

async function setPaneFont(pane: Locator, size: string) {
  const page = pane.page();
  await pane.getByRole("button", { name: "Pane menu" }).click();
  await page.getByRole("menuitem", { name: "Font size" }).hover();
  await page.getByRole("menu", { name: "Font size" }).getByText(size, { exact: true }).click();
  await expect(page.getByRole("menu")).toHaveCount(0);
}

const panes = (device: Page) => device.locator('[data-slot="pane-card"]:visible');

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
    await page.getByRole("link", { name: /Account and devices/ }).click();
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
    await direct.getByRole("link", { name: /Account and devices/ }).click();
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
