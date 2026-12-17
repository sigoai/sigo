import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Locator, type Page } from "@playwright/test";

import { EnvironmentStreamService } from "../../packages/daemon-protocol/src/index.ts";
import { installApiProbe } from "./api-probe.ts";
import { localMounts, startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";
import { isolatedCore, space, tab, writeSpaces } from "./workbench-route-fixture.ts";

// SIGO-123: each Computer's workbench has its own URL `/computers/<environmentId>`, with the selected Space in search params.
// - Reloading the Environment workbench URL returns to the same Computer and the same Space;
// - Forward/back between Spaces does not do a full page reload: Environment connection (Inbox stream) and sidebar collapse state are preserved;
// - Inbox and the command palette focus pinned terminals and open unpinned terminals in Peek.
// - A direct terminal link replaces its history entry with the canonical workbench URL.
// - Missing terminals recover in the workbench without attempting an attachment for the target.
// Runs against Local workbench (local page of `sigo start`, Local owner identity, ADR-0014): local also addresses by real Environment ID, without `?service=`.
// Desktop window loads the same Web shell and connects to the same Host daemon, so it is not duplicated here.
// Expected values come from independent sources: core's herdr-app layout document is written directly, and Space/core IDs come from core and the test itself.

const hc = process.env.SIGO_TEST_HC;

const sidebarOf = (page: Page) => page.getByRole("complementary", { name: "Sidebar" });
const spaceRow = (page: Page, name: string) =>
  sidebarOf(page).locator('[data-slot="space-row"]').filter({ hasText: name });

/** Selected Space: sidebar row is pressed and the tab bar tablist belongs to this Space. */
async function expectSpace(page: Page, name: string) {
  await expect(spaceRow(page, name)).toHaveAttribute("aria-pressed", "true", { timeout: 20_000 });
  const tabs = page.getByRole("region", { name: "Tab bar" });
  await expect(tabs.getByRole("tablist", { name: `${name} tabs` })).toBeVisible({
    timeout: 20_000,
  });
}

/** Workbench location in URL: pathname and search params (order-independent). */
function place(url: string) {
  const parsed = new URL(url);
  return {
    pathname: parsed.pathname,
    search: Object.fromEntries([...parsed.searchParams].sort(([a], [b]) => a.localeCompare(b))),
  };
}

/** Page did not perform a full reload: marker stays intact and only the initial navigation entry exists. */
async function markDocument(page: Page) {
  await page.evaluate(() => Object.assign(window, { sigoRouteMarker: "kept" }));
}
async function sameDocument(page: Page) {
  return page.evaluate(() => ({
    marker: (window as unknown as { sigoRouteMarker?: string }).sigoRouteMarker,
    navigations: performance.getEntriesByType("navigation").length,
  }));
}

function terminalPeek(page: Page, name: string) {
  return page.getByRole("dialog", { name: `${name} peek`, exact: true });
}

/** Pointing to a nonexistent terminal or core: error state offers "Back to workbench", connects no terminal stream, and clicking returns to this Computer's workbench. */
async function expectUnavailable(page: Page, evidence?: string) {
  const unavailable = page.locator('[data-slot="terminal-unavailable"]');
  await expect(unavailable).toContainText("Terminal link is no longer valid", {
    timeout: 20_000,
  });
  await expect(page.locator(".terminal-peek")).toHaveCount(0);
  await expect(sidebarOf(page)).toBeVisible();
  if (evidence) await page.screenshot({ path: evidence });
  await unavailable.getByRole("link", { name: "Back to workbench" }).click();
}

async function openPalette(page: Page) {
  await sidebarOf(page).getByRole("button", { name: "Jump to terminal or Space" }).click();
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await expect(palette).toBeVisible();
  return palette;
}

async function choose(palette: Locator, query: string, option: RegExp) {
  await palette.getByPlaceholder("Search or run a command").fill(query);
  await palette.getByRole("option", { name: option }).click();
  await expect(palette).toHaveCount(0);
}

test("local workbench uses /computers/<id>, reload keeps Space, history preserves connection and sidebar collapse, Inbox locates pane, Cmd+K opens Peek for a terminal, and invalid routes recover", async ({
  page,
  browser,
}) => {
  test.skip(!hc, "需要隔离的真实 hc");
  test.setTimeout(180_000);
  const root = mkdtempSync("/tmp/sigo-workbench-routes-");
  const socket = join(root, "hc.sock");
  const { start, late, exited, report, stop } = isolatedCore(root, socket);
  let local: LocalEnvironment | undefined;
  let started = false;
  try {
    const { ask, shell } = start();
    started = true;
    // The command palette opens an unpinned terminal in the workbench.
    const solo = late("route-solo");
    await writeSpaces(socket, [space("sp-alpha", "alpha", ask), space("sp-beta", "beta", shell)]);
    local = await startLocalEnvironment({ root, coreSocket: socket });
    await local.signIn(page);
    await page.setViewportSize({ width: 1280, height: 900 });
    const tunnel = await installApiProbe(page);
    await page.addInitScript(() => {
      const opened: string[] = [];
      Reflect.set(window, "__mainSockets", opened);
      const Native = window.WebSocket;
      window.WebSocket = class extends Native {
        constructor(url: string | URL, protocols?: string | string[]) {
          super(url, protocols);
          opened.push(String(url));
        }
      };
    });
    await page.goto(local.href);
    const computer = new URL(local.href);
    // Local also opens with a real Environment ID, using the same URL structure as other Computers on an Account (no special local path segment).
    expect(computer.pathname).toMatch(/^\/computers\/[0-9a-f-]{36}$/);
    expect(computer.pathname).toBe(`/computers/${local.environmentId}`);
    await expect(page).toHaveURL(new RegExp(`${computer.pathname}$`), { timeout: 20_000 });

    // Select beta: URL includes Space and owning core, still under this Computer's workbench; local page has no service param.
    await spaceRow(page, "beta").click();
    await expectSpace(page, "beta");
    await expect.poll(() => place(page.url()).search).toMatchObject({ space: "sp-beta" });
    const beta = place(page.url());
    expect(beta.pathname).toBe(computer.pathname);
    expect(beta.search.service).toBeUndefined();
    expect(beta.search.core).toBeTruthy();

    // Reload: returns to the same Computer and the same Space.
    await page.reload();
    await expectSpace(page, "beta");
    expect(place(page.url())).toEqual(beta);

    // After collapsing the sidebar, forward/back between Spaces does not do a full page reload (Environment connection and sidebar state stay in the same page),
    // sidebar stays collapsed, and the Computer shows no offline banner.
    await markDocument(page);
    await spaceRow(page, "alpha").click();
    await expectSpace(page, "alpha");
    await expect.poll(() => place(page.url()).search).toMatchObject({ space: "sp-alpha" });
    const alpha = place(page.url());
    await page.getByRole("button", { name: "Collapse sidebar" }).click();
    const shellFrame = page.locator(".workbench-shell");
    await expect(shellFrame).toHaveAttribute("data-sidebar", "collapsed");
    // Silent reconnects in the same document also count as drops: record Computer attach calls (connect/grant, which local pages should never make), Environment resubscribes, and Account session/grant requests;
    // none of them may increase across forward/back navigation.
    const reconnects = async () =>
      (await page.evaluate(
        () => (Reflect.get(window, "__mainSockets") as string[] | undefined)?.length ?? 0,
      )) +
      (await tunnel.requests("/api/grant")).length +
      (await tunnel.topicOpens(EnvironmentStreamService.method.streamEnvironment.path)).length;
    const accountCalls: string[] = [];
    const onRequest = (request: { url(): string }) => {
      const { pathname } = new URL(request.url());
      if (pathname.endsWith("/get-session") || pathname.endsWith("/grant"))
        accountCalls.push(pathname);
    };
    page.on("request", onRequest);
    const before = await reconnects();
    expect(before).toBeGreaterThan(0);
    await page.goBack();
    await expect(page.locator('[data-slot="space-breadcrumb"]')).toContainText("beta");
    expect(place(page.url())).toEqual(beta);
    await expect(shellFrame).toHaveAttribute("data-sidebar", "collapsed");
    await page.goForward();
    await expect(page.locator('[data-slot="space-breadcrumb"]')).toContainText("alpha");
    expect(place(page.url())).toEqual(alpha);
    await expect(shellFrame).toHaveAttribute("data-sidebar", "collapsed");
    expect(await sameDocument(page)).toEqual({ marker: "kept", navigations: 1 });
    await expect(page.getByText("Could not reach this computer")).toHaveCount(0);
    await expect(page.getByText("Inbox disconnected, reconnecting…")).toHaveCount(0);
    expect(await reconnects()).toBe(before);
    page.off("request", onRequest);
    expect(accountCalls).toEqual([]);
    await page.getByRole("button", { name: "Expand sidebar" }).click();
    await expect(shellFrame).toHaveAttribute("data-sidebar", "expanded");

    // Inbox navigates using the target Space's URL.
    await spaceRow(page, "beta").click();
    report(ask, "b");
    const entry = sidebarOf(page).locator(`[data-inbox-entry*='"${ask}"'][data-slot="inbox-row"]`);
    await expect(entry).toBeVisible({ timeout: 20_000 });
    await entry.click();
    await expect.poll(() => place(page.url())).toEqual(alpha);
    await expectSpace(page, "alpha");

    // Cmd+K on a layout-mapped terminal takes the same path as its Inbox row (SIGO-298): it switches to the owning Space and focuses
    // that Pane in place, without leaving the workbench for a standalone terminal page.
    await spaceRow(page, "beta").click();
    await expectSpace(page, "beta");
    await choose(await openPalette(page), "route-ask", /^route-ask/);
    await expect.poll(() => place(page.url())).toEqual(alpha);
    await expectSpace(page, "alpha");
    await expect(
      page.locator('[data-slot="pane-card"][data-focused="true"]:visible'),
    ).toContainText("route-ask");

    // An unpinned terminal opens in the existing workbench without adding a history entry.
    const beforePeek = page.url();
    const historyLength = await page.evaluate(() => history.length);
    await choose(await openPalette(page), "route-solo", /^route-solo/);
    const soloPeek = page.getByRole("dialog", { name: "route-solo peek" });
    await expect(soloPeek).toBeVisible();
    await expect(soloPeek.locator("[data-terminal-view]")).toBeVisible();
    await expect(soloPeek.locator("textarea")).toBeFocused();
    expect(page.url()).toBe(beforePeek);
    expect(await page.evaluate(() => history.length)).toBe(historyLength);
    await expectSpace(page, "alpha");
    const coreId = beta.search.core;
    expect(coreId).toBeTruthy();
    await choose(await openPalette(page), "beta", /^beta /);
    await expectSpace(page, "beta");
    await expect.poll(() => place(page.url())).toEqual(beta);
    await expect(soloPeek).toHaveCount(0);

    const askHref = new URL(`${computer.pathname}/terminals/${coreId}/${ask}`, computer).href;
    const soloHref = new URL(`${computer.pathname}/terminals/${coreId}/${solo}`, computer).href;
    const beforeBookmark = page.url();
    const historyBeforeBookmark = await page.evaluate(() => history.length);
    await page.goto(soloHref);
    await expect(terminalPeek(page, "route-solo")).toBeVisible();
    await expect.poll(() => place(page.url())).toEqual(alpha);
    expect(await page.evaluate(() => history.length)).toBe(historyBeforeBookmark + 1);
    await page.goBack();
    await expect(page).toHaveURL(beforeBookmark);
    expect(await page.evaluate(() => history.length)).toBe(historyBeforeBookmark + 1);
    await expectSpace(page, "beta");
    await page.goForward();
    await expect.poll(() => place(page.url())).toEqual(alpha);
    await expectSpace(page, "alpha");
    await expect(terminalPeek(page, "route-solo")).toHaveCount(0);

    // Reopening the original bookmark creates an observing Peek. Settings leaves that Peek in place.
    await page.goto(soloHref);
    const directPeek = terminalPeek(page, "route-solo");
    await expect(directPeek.locator("textarea")).toBeFocused();
    await page.getByLabel("Footer").getByRole("link", { name: "Settings" }).click();
    await expect(page.getByRole("navigation", { name: "Settings" })).toBeVisible();
    await page.getByRole("button", { name: "Close settings" }).click();
    await expect(directPeek.locator("textarea")).toBeFocused();
    await expect.poll(() => place(page.url())).toEqual(alpha);
    await page.reload();
    await expectSpace(page, "alpha");
    await expect(directPeek).toHaveCount(0);

    // A fresh browser opening a pinned bookmark focuses the existing pane.
    const other = await browser.newPage();
    try {
      await local.signIn(other);
      await other.goto(askHref);
      await expect.poll(() => place(other.url())).toEqual(alpha);
      await expect(
        other.getByRole("region", { name: "route-ask terminal" }).locator("textarea"),
      ).toBeFocused();
      await expect(other.locator(".terminal-peek")).toHaveCount(0);
      await other.screenshot({
        path: join(process.env.SIGO_EVIDENCE_DIR ?? root, "local-terminal-route-other-browser.png"),
      });
    } finally {
      await other.close();
    }

    // A direct link also opens a newly started terminal that has no visible Inbox row.
    const lateAsk = late("route-late");
    report(lateAsk, "b");
    await page.goto(new URL(`${computer.pathname}/terminals/${coreId}/${lateAsk}`, computer).href);
    await expect(terminalPeek(page, "route-late").locator("[data-terminal-view]")).toBeVisible();
    await expect(sidebarOf(page).locator(`[data-inbox-entry*='"${lateAsk}"']`)).toHaveCount(0);

    const done = exited("route-done");
    await page.goto(new URL(`${computer.pathname}/terminals/${coreId}/${done}`, computer).href);
    const doneView = terminalPeek(page, "route-done");
    await expect(doneView).toBeVisible();
    await expect.poll(() => place(page.url())).toEqual(alpha);
    await expect(page.locator('[data-slot="terminal-unavailable"]')).toHaveCount(0);

    await markDocument(page);
    await choose(await openPalette(page), "route-late", /^route-late/);
    await expect(doneView).toHaveCount(0);
    await expect(terminalPeek(page, "route-late").locator("[data-terminal-view]")).toBeVisible();
    expect(await sameDocument(page)).toEqual({ marker: "kept", navigations: 1 });
    expect((await localMounts(page)).map(({ address }) => address)).toContain(lateAsk);

    // Terminal URL pointing to a nonexistent terminal or core: recoverable error state; "Back to workbench" returns to this Computer's workbench (first Space).
    for (const [index, pathname] of [
      `${computer.pathname}/terminals/${coreId}/t99999`,
      `${computer.pathname}/terminals/core-gone/${ask}`,
    ].entries()) {
      await page.goto(new URL(pathname, computer).href);
      await expectUnavailable(
        page,
        join(process.env.SIGO_EVIDENCE_DIR ?? root, `local-terminal-route-missing-${index}.png`),
      );
      expect((await localMounts(page)).map(({ address }) => address)).not.toContain("t99999");
      await expectSpace(page, "alpha");
      expect(place(page.url())).toEqual({ pathname: computer.pathname, search: {} });
    }

    // URL pointing to a nonexistent Space or core: sidebar and main area fall back to the first Space (alpha) with only it pressed,
    // and invalid search params are cleared (local page has no service param, so search becomes empty).
    for (const stale of [
      { ...beta.search, space: "sp-gone" },
      { ...beta.search, core: "core-gone" },
    ]) {
      await page.goto(new URL(`${beta.pathname}?${new URLSearchParams(stale)}`, computer).href);
      await expectSpace(page, "alpha");
      await expect(
        sidebarOf(page).locator('[data-slot="space-row"][aria-pressed="true"]'),
      ).toHaveCount(1);
      await expect.poll(() => place(page.url())).toEqual({ pathname: beta.pathname, search: {} });
    }
    await page.screenshot({
      path: join(process.env.SIGO_EVIDENCE_DIR ?? root, "local-workbench-routes.png"),
    });
    console.log("Local workbench and bookmark URLs", { beta, alpha, askHref });
  } finally {
    try {
      await local?.dispose();
    } finally {
      try {
        if (started) stop();
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }
});

test("Inbox 跨 Space 显示目标标签的全部窗格，恢复单窗格放大并聚焦匹配的终端", async ({ page }) => {
  test.skip(!hc, "需要隔离的真实 hc");
  test.setTimeout(90_000);
  const root = mkdtempSync("/tmp/sigo-inbox-focus-");
  const socket = join(root, "hc.sock");
  const { start, report, stop } = isolatedCore(root, socket);
  let local: LocalEnvironment | undefined;
  let started = false;
  try {
    const { ask, shell } = start();
    started = true;
    const alphaSpace = space("sp-alpha", "alpha", shell);
    alphaSpace.tabs.push(tab("sp-target", "Target", ask, shell));
    const gammaSpace = space("sp-gamma", "gamma", ask);
    gammaSpace.tabs.push(
      tab("sp-duplicate", "Duplicate", shell, ask),
      tab("sp-other", "Other", shell),
    );
    await writeSpaces(socket, [alphaSpace, space("sp-beta", "beta", shell), gammaSpace]);
    local = await startLocalEnvironment({ root, coreSocket: socket });
    await local.signIn(page);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(local.href);
    // alpha remembers Main. Opening from Inbox across Spaces must select Target while keeping the other Pane in that Tab.
    await expectSpace(page, "alpha");
    await spaceRow(page, "beta").click();
    await expectSpace(page, "beta");
    report(ask, "b");
    const entry = sidebarOf(page).locator(`[data-inbox-entry*='"${ask}"'][data-slot="inbox-row"]`);
    await expect(entry).toHaveAttribute("data-group", "attention", { timeout: 20_000 });
    await expect(entry).not.toHaveAttribute("aria-current");
    // The selected Space and Inbox can render before the router commits the Space URL.
    const coreId = await spaceRow(page, "beta").getAttribute("data-core-id");
    expect(coreId).toBeTruthy();
    const pathname = new URL(local.href).pathname;
    await expect
      .poll(() => place(page.url()))
      .toEqual({ pathname, search: { core: coreId, space: "sp-beta" } });
    await entry.click();
    await expect
      .poll(() => place(page.url()))
      .toEqual({
        pathname,
        search: { core: coreId, space: "sp-alpha" },
      });
    await expectSpace(page, "alpha");
    await expect(page.getByRole("tab", { name: "Target" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(page.getByRole("region", { name: "Terminal screen" })).toHaveCount(2);
    await expect(page.locator('[data-focused="true"] .terminal-viewport textarea')).toBeFocused();
    await expect(entry).toHaveAttribute("aria-current", "true");
    await page.keyboard.type("w");
    await page.keyboard.press("Enter");
    await expect(entry).toHaveAttribute("data-group", "active");
    await expect(entry).toHaveAttribute("aria-current", "true");

    // A copy in the current Tab takes precedence over this Space's Main and another Space; clicking Inbox also restores split panes.
    await spaceRow(page, "gamma").click();
    await expectSpace(page, "gamma");
    // When the current Tab has no matching Pane, gamma's Main takes precedence over alpha which comes first.
    await page.getByRole("tab", { name: "Other" }).click();
    await expect(page.getByRole("tab", { name: "Other" })).toHaveAttribute("aria-selected", "true");
    await entry.click();
    await expect(page.getByRole("tab", { name: "Main" })).toHaveAttribute("aria-selected", "true");
    await expectSpace(page, "gamma");
    const duplicateTab = page.getByRole("tab", { name: "Duplicate" });
    await duplicateTab.click();
    await expect(duplicateTab).toHaveAttribute("aria-selected", "true");
    const panes = page.getByRole("region", { name: "Terminal screen" });
    await expect(panes).toHaveCount(2);
    await page.getByRole("button", { name: "Pane menu" }).last().click();
    await page.getByRole("menuitem", { name: "Zoom pane" }).click();
    await expect(panes).toHaveCount(1);
    await entry.click();
    await expectSpace(page, "gamma");
    await expect(duplicateTab).toHaveAttribute("aria-selected", "true");
    await expect(panes).toHaveCount(2);
    await expect(panes.last().locator("textarea")).toBeFocused();
    await expect(entry).toHaveAttribute("aria-current", "true");
    if (process.env.SIGO_EVIDENCE_DIR)
      await page.screenshot({ path: join(process.env.SIGO_EVIDENCE_DIR, "inbox-split-focus.png") });
    await panes.first().click();
    await expect(panes.first().locator("textarea")).toBeFocused();
    await expect(entry).not.toHaveAttribute("aria-current");
    await expectSpace(page, "gamma");
    await panes.last().click();
    await expect(panes.last().locator("textarea")).toBeFocused();
    await expect(entry).toHaveAttribute("aria-current", "true");
    const spaceBackground = await spaceRow(page, "gamma").evaluate(
      (row) => getComputedStyle(row).backgroundColor,
    );
    expect(spaceBackground).not.toBe("rgba(0, 0, 0, 0)");
    await expect(entry).toHaveCSS("background-color", spaceBackground);
  } finally {
    try {
      await local?.dispose();
    } finally {
      try {
        if (started) stop();
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }
});

test("DeskShell sidebar animates collapse and expand under default motion and settles cleanly", async ({
  page,
}) => {
  test.skip(!hc, "Real core binary not provided (SIGO_TEST_HC)");
  test.setTimeout(90_000);
  const root = mkdtempSync("/tmp/sigo-sidebar-motion-");
  const socket = join(root, "hc.sock");
  const { start, stop } = isolatedCore(root, socket);
  let local: LocalEnvironment | undefined;
  let started = false;
  try {
    const { shell: terminal } = start();
    started = true;
    await writeSpaces(socket, [space("sp-alpha", "alpha", terminal)]);
    local = await startLocalEnvironment({ root, coreSocket: socket });
    await local.signIn(page);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto(local.href);
    await expectSpace(page, "alpha");

    const shell = page.locator(".workbench-shell");
    const sidebar = sidebarOf(page);
    const breadcrumb = page.locator('[data-slot="space-breadcrumb"]');

    // Expanded initial state: settled with no animation and persistent left/right toggle anchors pinned.
    await expect(shell).toHaveAttribute("data-sidebar", "expanded");
    await expect(shell).toHaveAttribute("data-sidebar-phase", "expanded");
    await expect(shell).toHaveAttribute("data-right-rail", "closed");
    await expect(shell).toHaveAttribute("data-right-rail-phase", "collapsed");
    await expect(breadcrumb).toHaveCount(0);

    // Collapsing sidebar uses spring motion, keeps the persistent left toggle stationary and focused, and reveals Space breadcrumb.
    const collapseButton = page.getByRole("button", { name: "Collapse sidebar" });
    const leftAnchorBefore = await collapseButton.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { left: Math.round(r.left), top: Math.round(r.top) };
    });
    await collapseButton.click();
    await expect(shell).toHaveAttribute("data-sidebar", "collapsed");
    await expect(shell).toHaveAttribute("data-sidebar-phase", "collapsed");
    await expect(sidebar).toBeHidden();
    const expandButton = page.getByRole("button", { name: "Expand sidebar" });
    await expect(expandButton).toBeVisible();
    await expect(expandButton).toBeFocused();
    const leftAnchorAfter = await expandButton.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { left: Math.round(r.left), top: Math.round(r.top) };
    });
    expect(leftAnchorAfter).toEqual(leftAnchorBefore);
    await expect(breadcrumb).toContainText("alpha");

    // Reloading while collapsed starts directly in settled collapsed state without playing an animation.
    await page.reload();
    await expect(shell).toHaveAttribute("data-sidebar", "collapsed");
    await expect(shell).toHaveAttribute("data-sidebar-phase", "collapsed");
    await expect(sidebar).toBeHidden();

    // Expanding springs back to 264px, unmounts Space breadcrumb once settled, and keeps focus on the persistent toggle.
    await page.getByRole("button", { name: "Expand sidebar" }).click();
    await expect(shell).toHaveAttribute("data-sidebar", "expanded");
    await expect(shell).toHaveAttribute("data-sidebar-phase", "expanded");
    await expect(sidebar).toBeVisible();
    await expect(page.getByRole("button", { name: "Collapse sidebar" })).toBeFocused();
    await expect(breadcrumb).toHaveCount(0);
    await expect
      .poll(() => sidebar.evaluate((el) => Math.round(el.getBoundingClientRect().width)))
      .toBe(264);

    // Opening and closing Files rail uses the same spring engine and keeps the right toggle stationary and focused.
    const showFilesButton = page.getByRole("button", { name: "Show files" });
    const rightAnchorBefore = await showFilesButton.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { right: Math.round(r.right), top: Math.round(r.top) };
    });
    await showFilesButton.click();
    await expect(shell).toHaveAttribute("data-right-rail", "open");
    await expect(shell).toHaveAttribute("data-right-rail-phase", "expanded");
    const hideFilesButton = page.getByRole("button", { name: "Hide files" });
    await expect(hideFilesButton).toBeFocused();
    const rightAnchorAfter = await hideFilesButton.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { right: Math.round(r.right), top: Math.round(r.top) };
    });
    expect(rightAnchorAfter).toEqual(rightAnchorBefore);
    await hideFilesButton.click();
    await expect(shell).toHaveAttribute("data-right-rail", "closed");
    await expect(shell).toHaveAttribute("data-right-rail-phase", "collapsed");

    // Reduced motion settles immediately for both rails.
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.getByRole("button", { name: "Collapse sidebar" }).click();
    await expect(shell).toHaveAttribute("data-sidebar-phase", "collapsed");
    await expect(sidebar).toBeHidden();
    await page.getByRole("button", { name: "Expand sidebar" }).click();
    await expect(shell).toHaveAttribute("data-sidebar-phase", "expanded");
    await expect(sidebar).toBeVisible();
  } finally {
    try {
      await local?.dispose();
    } finally {
      try {
        if (started) stop();
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }
});

test("WorkbenchTabBar sliding thumb animates between tabs under default motion and settles cleanly", async ({
  page,
}) => {
  test.skip(!hc, "Real core binary not provided (SIGO_TEST_HC)");
  test.setTimeout(90_000);
  const root = mkdtempSync("/tmp/sigo-tab-motion-");
  const socket = join(root, "hc.sock");
  const core = isolatedCore(root, socket);
  let local: LocalEnvironment | undefined;
  let started = false;
  try {
    const { shell } = core.start();
    started = true;
    const extra = core.late("route-extra");
    await writeSpaces(socket, [
      {
        id: "source",
        name: "Source",
        folder: "",
        tabs: [tab("one", "One", shell), tab("two", "Two long title", extra)],
      },
    ]);
    local = await startLocalEnvironment({ root, coreSocket: socket });
    await local.signIn(page);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto(local.href);
    await expectSpace(page, "Source");

    const one = page.locator('[data-workbench-tab="tb-one"]');
    const two = page.locator('[data-workbench-tab="tb-two"]');
    const oneThumb = one.locator('[data-slot="segment-thumb"]');
    const twoThumb = two.locator('[data-slot="segment-thumb"]');

    await expect(oneThumb).toBeVisible();
    await expect(twoThumb).toHaveCount(0);

    const startRect = await one.evaluate((el) => {
      const { left, width } = el.getBoundingClientRect();
      return { left, width };
    });
    const endRect = await two.evaluate((el) => {
      const { left, width } = el.getBoundingClientRect();
      return { left, width };
    });
    expect(endRect.left).toBeGreaterThan(startRect.left + 10);
    expect(endRect.width).toBeGreaterThan(startRect.width + 20);

    // Sample the visual bounding box of the shared-layout thumb across animation frames after click.
    const sampled = page.evaluate(
      () =>
        new Promise<Array<{ left: number; width: number }>>((resolve) => {
          const samples: Array<{ left: number; width: number }> = [];
          const target = document.querySelector<HTMLElement>('[data-workbench-tab="tb-two"]');
          if (!target) {
            resolve(samples);
            return;
          }
          target.addEventListener(
            "click",
            () => {
              let remaining = 35;
              const tick = () => {
                const thumb = document.querySelector<HTMLElement>(
                  '[data-workbench-tab="tb-two"] [data-slot="segment-thumb"]',
                );
                if (thumb) {
                  const rect = thumb.getBoundingClientRect();
                  samples.push({
                    left: Math.round(rect.left * 10) / 10,
                    width: Math.round(rect.width * 10) / 10,
                  });
                }
                remaining -= 1;
                if (remaining > 0) requestAnimationFrame(tick);
                else resolve(samples);
              };
              requestAnimationFrame(tick);
            },
            { once: true },
          );
        }),
    );

    await two.click();
    await expect(twoThumb).toBeVisible();
    const frames = await sampled;

    const intermediateLefts = new Set(
      frames
        .map((frame) => frame.left)
        .filter((left) => left > startRect.left + 1 && left < endRect.left - 1),
    );
    expect(intermediateLefts.size).toBeGreaterThanOrEqual(2);

    await expect
      .poll(async () => {
        const thumbBox = await twoThumb.evaluate((el) => el.getBoundingClientRect());
        const tabBox = await two.evaluate((el) => el.getBoundingClientRect());
        return (
          Math.abs(thumbBox.left - tabBox.left) <= 1 && Math.abs(thumbBox.width - tabBox.width) <= 1
        );
      })
      .toBe(true);

    // Under reduced motion, switching back settles cleanly onto the first tab.
    await page.emulateMedia({ reducedMotion: "reduce" });
    await one.click();
    await expect(oneThumb).toBeVisible();
    await expect(twoThumb).toHaveCount(0);
    await expect
      .poll(async () => {
        const thumbBox = await oneThumb.evaluate((el) => el.getBoundingClientRect());
        const tabBox = await one.evaluate((el) => el.getBoundingClientRect());
        return (
          Math.abs(thumbBox.left - tabBox.left) <= 1 && Math.abs(thumbBox.width - tabBox.width) <= 1
        );
      })
      .toBe(true);
  } finally {
    try {
      await local?.dispose();
    } finally {
      try {
        if (started) core.stop();
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }
});

test("DeskShell right rail opens as a full-height overlay drawer on <=720px and medium-narrow viewports with scrim, Escape dismiss, and focus return", async ({
  page,
}) => {
  test.skip(!hc, "Real core binary not provided (SIGO_TEST_HC)");
  test.setTimeout(90_000);
  const root = mkdtempSync("/tmp/sigo-narrow-overlay-");
  const socket = join(root, "hc.sock");
  const { start, stop } = isolatedCore(root, socket);
  let local: LocalEnvironment | undefined;
  let started = false;
  try {
    const { shell: terminal } = start();
    started = true;
    await writeSpaces(socket, [space("sp-alpha", "alpha", terminal)]);
    local = await startLocalEnvironment({ root, coreSocket: socket });
    await local.signIn(page);
    await page.setViewportSize({ width: 840, height: 900 });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto(local.href);
    await expectSpace(page, "alpha");

    const shell = page.locator(".workbench-shell");
    const track = page.locator('[data-slot="right-rail-track"]');
    const scrim = page.locator('[data-slot="right-rail-scrim"]');
    const resizeHandle = page.locator('[data-slot="right-rail-resize-handle"]');
    const rightToggle = page.locator(".workbench-anchor-right [data-right-rail-toggle]");

    // Medium-narrow desktop (840px, >720px): opens as full-height right overlay with scrim and active drag-resize handle.
    await rightToggle.click();
    await expect(shell).toHaveAttribute("data-right-rail", "open");
    await expect(shell).toHaveAttribute("data-right-rail-overlay", "true");
    await expect(shell).toHaveAttribute("data-right-rail-phase", "expanded");
    await expect(scrim).toBeVisible();
    await expect(resizeHandle).toBeVisible();

    const mediumBox = await track.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return {
        top: Math.round(r.top),
        right: Math.round(r.right),
        bottom: Math.round(r.bottom),
        width: Math.round(r.width),
      };
    });
    expect(mediumBox.top).toBe(0);
    expect(mediumBox.bottom).toBe(900);
    expect(mediumBox.right).toBe(840);
    expect(mediumBox.width).toBe(288);

    // Left-edge drag-resize stays active in medium-narrow overlay and widens then closes past snap threshold.
    const handleBox = await resizeHandle.boundingBox();
    expect(handleBox).not.toBeNull();
    await page.mouse.move(handleBox!.x + handleBox!.width / 2, handleBox!.y + 200);
    await page.mouse.down();
    await page.mouse.move(handleBox!.x - 52, handleBox!.y + 200, { steps: 4 });
    await page.mouse.up();
    await expect
      .poll(() => track.evaluate((el) => Math.round(el.getBoundingClientRect().width)))
      .toBeGreaterThan(320);

    // Clicking scrim dismisses the overlay drawer and returns keyboard focus to the right anchor toggle.
    await scrim.click({ position: { x: 20, y: 450 } });
    await expect(shell).toHaveAttribute("data-right-rail", "closed");
    await expect(shell).toHaveAttribute("data-right-rail-phase", "collapsed");
    await expect(scrim).toHaveCount(0);
    await expect(rightToggle).toBeFocused();

    // Pressing Escape also dismisses the overlay drawer and returns keyboard focus to the right anchor toggle.
    await rightToggle.click();
    await expect(shell).toHaveAttribute("data-right-rail-phase", "expanded");
    await page.keyboard.press("Escape");
    await expect(shell).toHaveAttribute("data-right-rail", "closed");
    await expect(shell).toHaveAttribute("data-right-rail-phase", "collapsed");
    await expect(rightToggle).toBeFocused();

    // Narrow viewport (<=720px, 390x844): full-height right overlay (never bottom 40dvh), width clamped to <= vw - 48 and >= 240, resize handle hidden.
    await page.setViewportSize({ width: 390, height: 844 });
    await rightToggle.click();
    await expect(shell).toHaveAttribute("data-right-rail", "open");
    await expect(shell).toHaveAttribute("data-right-rail-overlay", "true");
    await expect(shell).toHaveAttribute("data-right-rail-phase", "expanded");
    await expect(scrim).toBeVisible();
    await expect(resizeHandle).toHaveCount(0);

    const narrowBox = await track.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return {
        top: Math.round(r.top),
        right: Math.round(r.right),
        bottom: Math.round(r.bottom),
        width: Math.round(r.width),
      };
    });
    expect(narrowBox.top).toBe(0);
    expect(narrowBox.bottom).toBe(844);
    expect(narrowBox.right).toBe(390);
    expect(narrowBox.width).toBeGreaterThanOrEqual(240);
    expect(narrowBox.width).toBeLessThanOrEqual(390 - 48);

    // Clicking left 48px dismiss band closes drawer and focuses right anchor.
    await scrim.click({ position: { x: 20, y: 420 } });
    await expect(shell).toHaveAttribute("data-right-rail", "closed");
    await expect(shell).toHaveAttribute("data-right-rail-phase", "collapsed");
    await expect(rightToggle).toBeFocused();

    // Reduced motion settles narrow overlay open and close immediately.
    await page.emulateMedia({ reducedMotion: "reduce" });
    await rightToggle.click();
    await expect(shell).toHaveAttribute("data-right-rail-phase", "expanded");
    await expect(shell).not.toHaveAttribute("data-shell-animating");
    await page.keyboard.press("Escape");
    await expect(shell).toHaveAttribute("data-right-rail-phase", "collapsed");
    await expect(shell).not.toHaveAttribute("data-shell-animating");
    await expect(rightToggle).toBeFocused();
  } finally {
    try {
      await local?.dispose();
    } finally {
      try {
        if (started) stop();
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }
});
