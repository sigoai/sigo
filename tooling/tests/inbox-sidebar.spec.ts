import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { expect, test, type Locator, type Page } from "@playwright/test";

import { terminalRerunReceiptSchema } from "#test-fixtures/terminals-contract";

import { launchDesktop } from "./desktop-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";
import { writeProbeSpaces } from "./space-switch-probe-layout.ts";

// SIGO-74: sidebar Inbox from the MainCards design board. Probes in a real isolated core report OSC 7501 on stdin instructions;
// the page sidebar groups into four colors, collapses "Done / Idle" with counts, bolds unread items, nests helpers under parent entries,
// and cycles through "Needs you" entries with Cmd+J.
// Expected order and colors come from independent sources: `hc get`'s status_ms and design-tokens CSS variables.
// Browser cases hit the Local workbench (Local owner identity, ADR-0014); Desktop case only checks native shell capability: Cmd+J intercepted via main-process menu (`nativeKey`).

const hc = process.env.SIGO_TEST_HC;
const terminalInput = (page: Page, address: string) =>
  page.locator(`.terminal-viewport[data-scene-address="${address}"]:visible textarea`);

type ElectronApp = Awaited<ReturnType<typeof launchDesktop>>;
type Modifier = "meta" | "control" | "shift" | "alt";
/**
 * Sends a key along the real keyboard path: through main-process before-input-event (where the unified keymap intercepts), then to the page.
 * Playwright's `page.keyboard` goes over CDP directly into the renderer process and cannot test main-process interception.
 */
async function nativeKey(app: ElectronApp, keyCode: string, modifiers: Modifier[] = []) {
  await app.evaluate(
    ({ BrowserWindow }, [code, mods]) => {
      const contents = BrowserWindow.getAllWindows()[0]!.webContents;
      contents.sendInputEvent({ type: "keyDown", keyCode: code, modifiers: mods });
      contents.sendInputEvent({ type: "keyUp", keyCode: code, modifiers: mods });
    },
    [keyCode, modifiers] as const,
  );
}

const PROBE = String.raw`
import os, subprocess, sys, tty
hc = sys.argv[1]
def commands():
    if len(sys.argv) < 3:
        yield from sys.stdin
        return
    tty.setraw(0)
    with open(sys.argv[2], 'ab', buffering=0) as log:
        pending = bytearray()
        while data := os.read(0, 1):
            log.write(data)
            if data in (b'\r', b'\n'):
                yield pending.decode()
                pending.clear()
            else:
                pending.extend(data)
def report(fields): print('\x1b]7501;' + fields + '\x1b\\', end='', flush=True)
for line in commands():
    command = line.strip()
    if command == 'w': report('state=working:title=5pW055CG5o+Q5Lqk')
    elif command == 'a': report('state=working')
    elif command == 'b': report('state=blocked:kind=question')
    elif command == 'd': report('state=done')
    elif command == 'i': report('state=idle')
    elif command == 'q': sys.exit(0)
    elif command == 'c':
        subprocess.run([hc, 'run', '--bg', '--no-notify', '--name', 'helper', 'python3', '-u', '-c',
            "import time; print('\\x1b]7501;state=working\\x1b\\\\', end='', flush=True); time.sleep(600)"],
            check=True, stdout=subprocess.DEVNULL)
`;

/** Computed color on the current page for a color variable in design-tokens. */
function tokenColor(page: Page, token: string) {
  return page.evaluate((name) => {
    const probe = document.createElement("span");
    probe.style.color = `var(--${name})`;
    document.body.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  }, token);
}

const style = (locator: Locator, property: "color" | "fontWeight") =>
  locator.evaluate((element, name) => getComputedStyle(element)[name], property);

function isolatedCore(root: string, socket: string) {
  const env = {
    PATH: process.env.PATH ?? "",
    HOME: root,
    HC_SOCKET: socket,
    XDG_RUNTIME_DIR: root,
    XDG_CONFIG_HOME: root,
    XDG_STATE_HOME: root,
    XDG_DATA_HOME: root,
    XDG_CACHE_HOME: root,
  };
  const core = (...args: string[]) =>
    execFileSync(hc!, args, { env, cwd: root, encoding: "utf8", timeout: 15_000 });
  const run = (name: string, parent: string | null, ...command: string[]) =>
    terminalRerunReceiptSchema.parse(
      JSON.parse(
        core(
          "run",
          "--bg",
          ...(parent === null ? ["--no-parent"] : ["--parent", parent]),
          "--no-notify",
          "--name",
          name,
          ...command,
        ),
      ),
    ).terminalId;
  const get = (address: string) =>
    JSON.parse(core("get", address, "--json")) as {
      status: { state: string } | null;
      status_ms: number | null;
      turn: number;
      parent: string | null;
      labels: Record<string, string>;
    };
  writeFileSync(join(root, "probe.py"), PROBE);
  const probe = (name: string, parent: string | null = null, inputLog?: string) =>
    run(
      name,
      parent,
      "python3",
      "-u",
      join(root, "probe.py"),
      hc!,
      ...(inputLog ? [inputLog] : []),
    );
  async function report(address: string, command: string, state: string) {
    core("keys", address, command, "enter");
    await expect.poll(() => get(address).status?.state, { timeout: 15_000 }).toBe(state);
  }
  return { core, run, get, probe, report };
}

test("Inbox indents a grandchild immediately below its parent", async ({ page }) => {
  test.skip(!hc, "需要隔离的真实 hc");
  test.setTimeout(60_000);
  const root = mkdtempSync("/tmp/sigo-inbox-nested-");
  const socket = join(root, "hc.sock");
  const { core, get, probe, report } = isolatedCore(root, socket);
  let local: LocalEnvironment | undefined;
  let started = false;
  try {
    core("server", "start");
    started = true;
    const agent = probe("review");
    const sibling = probe("compare-docs", agent);
    const helper = probe("run-e2e", agent);
    const grandchild = probe("e2e-shard-2", helper);
    await writeProbeSpaces(socket, ["review"], [agent]);
    for (const address of [agent, sibling, helper, grandchild])
      await report(address, "a", "working");
    expect(get(sibling).parent).toBe(agent);
    expect(get(helper).parent).toBe(agent);
    expect(get(grandchild).parent).toBe(helper);

    local = await startLocalEnvironment({ root, coreSocket: socket });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: "dark" });
    await local.signIn(page);
    await page.goto(local.href);
    const active = page.getByRole("region", { name: "In progress" });
    await expect(active.getByRole("button", { name: "In progress 1" })).toBeVisible();
    const helpers = active.getByRole("group", { name: "Helpers for review" });
    await expect(helpers.locator("[data-slot=inbox-title]")).toHaveText([
      "run-e2e",
      "e2e-shard-2",
      "compare-docs",
    ]);
    // Each helper hangs off its parent on a rounded elbow in `line`; its mark sits under the parent's title (34px),
    // one 14px step deeper per level (decision 0149).
    const lineColor = await tokenColor(page, "line");
    const rootFontSize = await page.evaluate(() =>
      Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
    );
    for (const [title, inset] of [
      ["run-e2e", 34],
      ["e2e-shard-2", 48],
      ["compare-docs", 34],
    ] as const) {
      const row = helpers.getByRole("link", { name: new RegExp(title) });
      await expect(row).toHaveCSS("padding-left", `${(inset / 16) * rootFontSize}px`);
      const elbow = row.locator("[data-slot=nest-guide-elbow]");
      await expect(elbow).toHaveCSS("border-left-width", "1px");
      await expect(elbow).toHaveCSS("border-bottom-color", lineColor);
    }
    if (process.env.SIGO_EVIDENCE_DIR)
      await page.screenshot({ path: join(process.env.SIGO_EVIDENCE_DIR, "web-inbox-nested.png") });
  } finally {
    try {
      await local?.dispose();
    } finally {
      try {
        if (started) core("server", "stop");
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }
});

test("侧栏 Inbox 按四色分组、独立折叠、未读加粗、helper 嵌套，⌘J 依次打开等你处理", async ({
  page,
}) => {
  test.skip(!hc, "需要隔离的真实 hc");
  test.setTimeout(180_000);
  const root = mkdtempSync("/tmp/sigo-inbox-sidebar-");
  const socket = join(root, "hc.sock");
  const { core, run, get, probe, report } = isolatedCore(root, socket);
  let local: LocalEnvironment | undefined;
  let started = false;
  try {
    core("server", "start");
    started = true;
    const plain = run("plain", null, "python3", "-c", "import time; time.sleep(600)");
    const askA = probe("ask-a");
    const askB = probe("ask-b");
    const build = probe("build");
    const shipped = probe("shipped");
    const resting = probe("resting");
    run("unplaced", null, "python3", "-c", "import time; time.sleep(600)");
    await writeProbeSpaces(
      socket,
      ["plain", "ask-a", "ask-b", "build", "shipped", "resting"],
      [plain, askA, askB, build, shipped, resting],
    );
    core("label", shipped, "herdr.seen=0");
    local = await startLocalEnvironment({ root, coreSocket: socket });
    await local.signIn(page);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(local.href);
    const sidebar = page.getByRole("complementary", { name: "Sidebar" });

    // Fallback: no terminal has reported status yet.
    await expect(
      sidebar.getByText("No terminals on this computer have reported agent status yet."),
    ).toBeVisible({
      timeout: 20_000,
    });
    const fallback = sidebar.getByRole("region", { name: "Fallback notice" });
    for (const name of ["plain", "ask-a", "build"])
      await expect(fallback.getByRole("link", { name, exact: true })).toBeVisible();
    await fallback.getByRole("link", { name: "plain", exact: true }).click();
    await expect(page.getByRole("region", { name: "Terminal screen" })).toBeVisible();
    await expect(terminalInput(page, plain)).toBeFocused();
    await expect(page.locator(".terminal-peek")).toHaveCount(0);

    const unplaced = fallback.getByRole("link", { name: "unplaced", exact: true });
    await unplaced.click();
    const fallbackPeek = page.getByRole("dialog", { name: "unplaced peek" });
    await expect(fallbackPeek.getByRole("textbox", { name: "Terminal input" })).toBeFocused();
    const links = await fallback.getByRole("link").allTextContents();
    const index = links.indexOf("unplaced");
    const adjacent = links[index > 0 ? index - 1 : index + 1];
    if (!adjacent) throw new Error("Missing adjacent Fallback terminal");
    await page.keyboard.press(index > 0 ? "ArrowUp" : "ArrowDown");
    await expect(fallback.getByRole("link", { name: adjacent, exact: true })).toHaveAttribute(
      "aria-current",
      "true",
    );
    await expect(fallbackPeek).toBeHidden();
    await fallback.getByRole("link", { name: "plain", exact: true }).click();
    await expect(terminalInput(page, plain)).toBeFocused();

    await report(askA, "b", "blocked");
    await report(askB, "b", "blocked");
    await report(build, "w", "working");
    await report(shipped, "w", "working");
    await report(shipped, "d", "done");
    await report(resting, "i", "idle");
    core("keys", build, "c", "enter");
    let helper: string | undefined;
    await expect
      .poll(
        () => {
          const listed = JSON.parse(core("ls", "--json")) as {
            terminals: { name: string | null; address: string }[];
          };
          helper = listed.terminals.find(({ name }) => name === "helper")?.address;
          return helper && get(helper).status?.state;
        },
        { timeout: 15_000 },
      )
      .toBe("working");
    expect(get(helper!).parent).toBe(build);

    await page.goto(local.href);
    await expect(
      sidebar.getByText("No terminals on this computer have reported agent status yet."),
    ).toHaveCount(0, {
      timeout: 20_000,
    });
    const attention = sidebar.getByRole("region", { name: "Needs you" });
    const active = sidebar.getByRole("region", { name: "In progress" });
    // Needs you: newer status_ms comes first.
    const order = [
      { name: "ask-a", address: askA },
      { name: "ask-b", address: askB },
    ].sort((a, b) => (get(b.address).status_ms ?? 0) - (get(a.address).status_ms ?? 0));
    await expect(attention.locator("[data-slot=inbox-title]")).toHaveText(
      order.map(({ name }) => name),
    );
    // Inbox header count badge appears only when the Inbox section is collapsed (decision 0051 revision).
    const inboxToggle = sidebar
      .locator('[data-slot="sidebar-inbox"]')
      .getByRole("button", { name: /^Inbox/ });
    await expect(sidebar.getByLabel("2 items need you")).toHaveCount(0);
    await inboxToggle.click();
    await expect(sidebar.getByLabel("2 items need you")).toHaveText("2");
    await inboxToggle.click();
    // Helper nests under parent row; In progress has one top-level row.
    await expect(active.locator("[data-slot=inbox-row]")).toHaveCount(1);
    await expect(active.locator("[data-slot=inbox-row] [data-slot=inbox-title]")).toHaveText(
      "整理提交",
    );
    const helpers = active.getByRole("group", { name: /^Helpers for / });
    await expect(helpers.getByRole("link")).toHaveCount(1);
    await expect(helpers.locator("[data-slot=inbox-title]")).toHaveText("helper");
    // Top-level and nested sub-agent rows both lead with AgentMark and trail StatusDot (decision 0062).
    for (const row of [
      active.locator("[data-slot=inbox-row]").first(),
      helpers.locator("[data-slot=inbox-helper]").first(),
    ]) {
      await expect(
        row.evaluate((node) => {
          const agent = node.querySelector("[data-slot=pane-agent]");
          const title = node.querySelector("[data-slot=inbox-title]");
          const status = node.querySelector("[data-slot=status-dot]");
          return Boolean(
            agent &&
            title &&
            status &&
            agent.querySelector("svg") &&
            agent.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING &&
            title.compareDocumentPosition(status) & Node.DOCUMENT_POSITION_FOLLOWING,
          );
        }),
      ).resolves.toBe(true);
    }
    // Groups collapse independently; Done precedes In progress.
    const done = sidebar.getByRole("region", { name: "Done" });
    const idle = sidebar.getByRole("region", { name: "Idle" });
    const doneToggle = done.getByRole("button", { name: "Done 1" });
    await expect(doneToggle).toHaveAttribute("aria-expanded", "true");
    await expect(
      sidebar
        .locator("section[aria-label]")
        .filter({ has: page.locator("[data-slot=inbox-row]") })
        .evaluateAll((groups) => groups.map((group) => group.getAttribute("aria-label"))),
    ).resolves.toEqual(["Needs you", "Done", "In progress", "Idle"]);
    await doneToggle.click();
    await expect(done.locator("[data-slot=inbox-title]")).toHaveCount(0);
    await expect(idle.locator("[data-slot=inbox-title]")).toHaveText(["resting"]);
    await doneToggle.click();
    await expect(done.locator("[data-slot=inbox-title]")).toHaveText(["shipped"]);
    if (process.env.SIGO_EVIDENCE_DIR)
      await page.screenshot({ path: join(process.env.SIGO_EVIDENCE_DIR, "web-inbox-groups.png") });
    // Terminals that have not reported do not enter Inbox.
    await expect(sidebar.locator(`[data-inbox-entry*='"${plain}"']`)).toHaveCount(0);

    // Attention and done colors map to design-tokens status-* slots; in the sidebar the In progress spinner is
    // fg-subtle (decision 0149, tabs and pane headers keep status-active); Idle renders no status indicator.
    for (const [region, group, token] of [
      [attention, "attention", "status-attention"],
      [active, "active", "fg-subtle"],
      [done, "done", "status-done"],
    ] as const) {
      const icon = region.locator(`[data-tone=${group}]`).first();
      expect(await style(icon, "color"), group).toBe(await tokenColor(page, token));
    }
    await expect(idle.locator("[data-slot=status-dot]")).toHaveCount(0);
    expect(await style(helpers.locator("[data-tone=active]"), "color")).toBe(
      await tokenColor(page, "fg-subtle"),
    );
    expect(await tokenColor(page, "status-active")).not.toBe(await tokenColor(page, "accent"));

    // Unread titles are bold; once opened they become read and use the secondary color.
    const titleOf = (address: string) =>
      sidebar.locator(`[data-inbox-entry*='"${address}"'] [data-slot=inbox-title]`);
    for (const address of [askA, askB, build, helper!, shipped])
      expect(await style(titleOf(address), "fontWeight"), address).toBe("600");
    expect(await style(titleOf(resting), "fontWeight")).toBe("400");
    await sidebar.locator(`[data-inbox-entry*='"${askA}"']`).click();
    await expect(page).toHaveURL(/space=ask-a/);
    await expect.poll(() => style(titleOf(askA), "fontWeight")).toBe("400");
    expect(await style(titleOf(askA), "color")).toBe(await tokenColor(page, "fg-muted"));
    expect(await style(titleOf(askB), "fontWeight")).toBe("600");

    // Cmd+J starts from the focused pane and leaves focus in each destination.
    await expect(terminalInput(page, askA)).toBeFocused();
    let currentIndex = order.findIndex(({ address }) => address === askA);
    for (let press = 0; process.platform === "darwin" && press < 3; press++) {
      currentIndex = (currentIndex + 1) % order.length;
      const next = order[currentIndex]!;
      await page.keyboard.press("Meta+j");
      await expect(page).toHaveURL(new RegExp(`space=${next.name}`));
      await expect(terminalInput(page, next.address)).toBeFocused();
    }
    if (process.platform !== "darwin")
      await sidebar.locator(`[data-inbox-entry*='"${askB}"']`).click();
    await expect.poll(() => style(titleOf(askB), "fontWeight")).toBe("400");
    await sidebar.getByRole("button", { name: "Handle one by one" }).click();
    const queue = page.getByRole("dialog", { name: "Handle one by one" });
    const queuedTitle = await queue.getByRole("heading").textContent();
    const queued = order.find(({ name }) => name === queuedTitle);
    expect(queued).toBeDefined();
    await queue.getByRole("button", { name: "Open terminal" }).click();
    await expect(queue).toHaveCount(0);
    await expect(terminalInput(page, queued!.address)).toBeFocused();
  } finally {
    try {
      await local?.dispose();
    } finally {
      try {
        if (started) core("server", "stop");
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }
});

test("外部客户端与 Sigo 通过 core 标签共享已完成轮次", async ({ page }) => {
  test.skip(!hc, "需要隔离的真实 hc");
  test.setTimeout(90_000);
  const root = mkdtempSync("/tmp/sigo-inbox-seen-");
  const socket = join(root, "hc.sock");
  const { core, get, probe, report } = isolatedCore(root, socket);
  let local: LocalEnvironment | undefined;
  let started = false;
  try {
    core("server", "start");
    started = true;
    const other = probe("other");
    const shipped = probe("shipped");
    await writeProbeSpaces(socket, ["other", "shipped"], [other, shipped]);
    core("label", shipped, "herdr.seen=0");
    local = await startLocalEnvironment({ root, coreSocket: socket });
    await local.signIn(page);
    await page.goto(local.href);
    const sidebar = page.getByRole("complementary", { name: "Sidebar" });
    await expect(
      sidebar.getByText("No terminals on this computer have reported agent status yet."),
    ).toBeVisible();
    await report(shipped, "w", "working");
    await report(shipped, "d", "done");

    const done = sidebar.getByRole("region", { name: "Done" });
    const idle = sidebar.getByRole("region", { name: "Idle" });
    const shown = (region: Locator) => region.locator(`[data-inbox-entry*='"${shipped}"']`);
    await expect(shown(done)).toBeVisible();
    const firstTurn = get(shipped).turn;
    expect(firstTurn).toBeGreaterThan(0);
    core("label", shipped, `herdr.seen=${firstTurn}`);
    await expect(shown(idle)).toBeVisible();
    await expect(done).toHaveCount(0);

    // core can also end a turn with idle: still checks turn completion using the shared turn counter.
    await report(shipped, "w", "working");
    await report(shipped, "i", "idle");
    await expect(shown(done)).toBeVisible();
    await page.bringToFront();
    await shown(done).click();
    await expect(page).toHaveURL(/space=shipped/);
    await expect.poll(() => get(shipped).labels["herdr.seen"]).toBe(String(firstTurn + 1));
    await expect(shown(idle)).toBeVisible();

    // When the foreground terminal stays visible, a newly finished turn is also auto-acknowledged.
    await report(shipped, "w", "working");
    await report(shipped, "d", "done");
    await expect.poll(() => get(shipped).labels["herdr.seen"]).toBe(String(firstTurn + 2));
    await expect(shown(idle)).toBeVisible();
    if (process.env.SIGO_EVIDENCE_DIR)
      await page.screenshot({ path: join(process.env.SIGO_EVIDENCE_DIR, "web-inbox-seen.png") });
  } finally {
    try {
      await local?.dispose();
    } finally {
      try {
        if (started) core("server", "stop");
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }
});

test("Inbox 标记归环境：两个浏览器（各自的本机会话）看到同一份已读、稍后提醒与静音，新 turn 变回未读", async ({
  page,
  browser,
}) => {
  test.skip(!hc, "需要隔离的真实 hc");
  test.setTimeout(180_000);
  const root = mkdtempSync("/tmp/sigo-inbox-marks-");
  const socket = join(root, "hc.sock");
  const { core, get, probe, report } = isolatedCore(root, socket);
  let local: LocalEnvironment | undefined;
  let started = false;
  const other = await browser.newContext();
  try {
    core("server", "start");
    started = true;
    const ask = probe("ask");
    const later = probe("later");
    const quiet = probe("quiet");
    await writeProbeSpaces(socket, ["ask", "later", "quiet"], [ask, later, quiet]);
    // Shorten snooze duration to 8s and observe the Environment returning the entry to unread when it expires.
    local = await startLocalEnvironment({
      root,
      coreSocket: socket,
      env: { SIGO_INBOX_SNOOZE_MS: "8000" },
    });
    const deviceB = await other.newPage();
    for (const each of [page, deviceB]) {
      await local.signIn(each);
      await each.setViewportSize({ width: 1280, height: 900 });
      await each.goto(local.href);
    }
    for (const address of [ask, later, quiet]) await report(address, "b", "blocked");

    const sidebarA = page.getByRole("complementary", { name: "Sidebar" });
    const sidebarB = deviceB.getByRole("complementary", { name: "Sidebar" });
    const row = (sidebar: Locator, address: string) =>
      sidebar.locator(`[data-inbox-entry*='"${address}"']`);
    const weight = (sidebar: Locator, address: string) =>
      style(row(sidebar, address).locator("[data-slot=inbox-title]"), "fontWeight");
    const menu = async (address: string, name: string, item: string) => {
      await row(sidebarA, address).hover();
      await sidebarA.getByRole("button", { name: `More actions for ${name}` }).click();
      await page.getByRole("menuitem", { name: item }).click();
    };
    const expectCollapsedBadge = async (count: number) => {
      const toggle = sidebarB
        .locator('[data-slot="sidebar-inbox"]')
        .getByRole("button", { name: /^Inbox/ });
      await toggle.click();
      await expect(
        sidebarB.getByLabel(count === 1 ? "1 item needs you" : `${count} items need you`),
      ).toHaveText(String(count));
      await toggle.click();
    };
    for (const address of [ask, later, quiet])
      await expect.poll(() => weight(sidebarB, address), { timeout: 20_000 }).toBe("600");
    await expectCollapsedBadge(3);

    // Device A marks read via menu; device B updates without reload.
    await menu(ask, "ask", "Mark as read");
    await expect.poll(() => weight(sidebarB, ask), { timeout: 5000 }).toBe("400");
    expect(await style(row(sidebarB, ask).locator("[data-slot=inbox-title]"), "color")).toBe(
      await tokenColor(deviceB, "fg-muted"),
    );
    expect(await weight(sidebarA, ask)).toBe("400");

    // Probe enters a new turn (working then blocked, hc turn increments by 1): entry automatically becomes unread again.
    const turn = get(ask).turn;
    await report(ask, "w", "working");
    await report(ask, "b", "blocked");
    expect(get(ask).turn).toBeGreaterThan(turn);
    await expect.poll(() => weight(sidebarB, ask), { timeout: 10_000 }).toBe("600");

    // Remind in 1 hour (shortened to 8s here): moves into collapsed Snoozed group, returns unread when due.
    await menu(later, "later", "Remind in 1 hour");
    const attentionB = sidebarB.getByRole("region", { name: "Needs you" });
    await expect(row(attentionB, later)).toHaveCount(0, { timeout: 5000 });
    await expect(sidebarB.getByRole("button", { name: "Snoozed 1" })).toBeVisible();
    await expectCollapsedBadge(2);
    await expect(row(attentionB, later)).toHaveCount(1, { timeout: 20_000 });
    expect(await weight(sidebarB, later)).toBe("600");

    // Mute: stays in Inbox marked Muted, excluded from badge count.
    await menu(quiet, "quiet", "Mute this terminal");
    await expect(row(sidebarB, quiet).getByText("Muted")).toHaveCount(1, { timeout: 5000 });
    await expectCollapsedBadge(2);
    // Mute clears when terminal ends; new terminal with same name counts normally.
    core("keys", quiet, "q", "enter");
    await expect(row(sidebarB, quiet)).toHaveCount(0, { timeout: 15_000 });
    const again = probe("quiet");
    await writeProbeSpaces(socket, ["ask", "later", "quiet"], [ask, later, again]);
    await report(again, "b", "blocked");
    await expect(row(sidebarB, again)).toHaveCount(1, { timeout: 15_000 });
    await expect(row(sidebarB, again).getByText("Muted")).toHaveCount(0);
    await expectCollapsedBadge(3);
    const db = new DatabaseSync(join(root, "state", "notifications.sqlite"), {
      readOnly: true,
      // Host daemon's push loop may be writing: wait for the lock to clear instead of failing.
      timeout: 5000,
    });
    try {
      expect(db.prepare("SELECT COUNT(*) AS n FROM inbox_marks WHERE kind = 'mute'").get()?.n).toBe(
        0,
      );
    } finally {
      db.close();
    }
    await deviceB.screenshot({
      path: join(process.env.SIGO_EVIDENCE_DIR ?? root, "inbox-marks-device-b.png"),
    });
  } finally {
    try {
      await other.close();
      await local?.dispose();
    } finally {
      try {
        if (started) core("server", "stop");
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }
});

test("Desktop loads Inbox through the local Host daemon and Command+J opens Needs you @desktop", async () => {
  test.skip(
    process.env.SIGO_TEST_DESKTOP !== "1" || !hc,
    "需要可运行 Electron 的图形会话及隔离测试用的 hc。",
  );
  test.setTimeout(90_000);
  const root = mkdtempSync("/tmp/sigo-inbox-desk-");
  mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
  const socket = join(root, "herdr-core", "default.sock");
  const { core, probe, report } = isolatedCore(root, socket);
  let started = false;
  let app: ElectronApp | undefined;
  try {
    core("server", "start");
    started = true;
    const askLog = join(root, "ask-input.log");
    const busyLog = join(root, "busy-input.log");
    const ask = probe("desk-ask", null, askLog);
    const busy = probe("desk-busy", ask, busyLog);
    await writeProbeSpaces(socket, ["ask"], [ask]);
    app = await launchDesktop(root);
    const page = await app.firstWindow({ timeout: 10_000 });
    const sidebar = page.getByRole("complementary", { name: "Sidebar" });
    await expect(sidebar.getByText("No agents shown in Spaces.")).toBeVisible({
      timeout: 20_000,
    });

    // Projection connects directly to local core: entries appear incrementally via Inbox stream.
    await report(ask, "b", "blocked");
    await report(busy, "w", "working");
    const attention = sidebar.getByRole("region", { name: "Needs you" });
    await expect(attention.locator('[data-slot="inbox-row"] [data-slot=inbox-title]')).toHaveText(
      ["desk-ask"],
      {
        timeout: 15_000,
      },
    );
    const active = sidebar.getByRole("group", { name: "Helpers for desk-ask" });
    await expect(active.locator("[data-slot=inbox-title]")).toHaveText(["整理提交"]);
    expect(await style(attention.locator("[data-tone=attention]").first(), "color")).toBe(
      await tokenColor(page, "status-attention"),
    );
    expect(await style(active.locator("[data-tone=active]"), "color")).toBe(
      await tokenColor(page, "status-active"),
    );
    expect(await style(attention.locator("[data-slot=inbox-title]").first(), "fontWeight")).toBe(
      "600",
    );

    const readInput = () => [readFileSync(askLog, "hex"), readFileSync(busyLog, "hex")];
    const beforeJump = readInput();
    await sidebar.getByRole("link", { name: /整理提交/ }).click();
    await expect(terminalInput(page, busy)).toBeFocused();
    await nativeKey(app, "J", ["meta"]);
    await expect(terminalInput(page, ask)).toBeFocused();
    expect(readInput()).toEqual(beforeJump);
    await expect
      .poll(() => style(attention.locator("[data-slot=inbox-title]").first(), "fontWeight"))
      .toBe("400");

    await report(busy, "b", "blocked");
    await expect(sidebar.locator(`[data-inbox-entry*='"${busy}"']`)).toHaveAttribute(
      "data-group",
      "attention",
    );
    const beforeCycle = readInput();
    await page.getByRole("button", { name: "Collapse sidebar", exact: true }).click();
    await expect(sidebar).toBeHidden();
    await terminalInput(page, ask).focus();
    await nativeKey(app, "J", ["meta"]);
    const peek = page.getByRole("dialog", { name: "desk-busy peek" });
    await expect(peek.locator("textarea")).toBeFocused();
    await nativeKey(app, "J", ["meta"]);
    await expect(terminalInput(page, ask)).toBeFocused();
    await expect(sidebar).toBeHidden();
    expect(readInput()).toEqual(beforeCycle);
    await page.screenshot({
      path: join(process.env.SIGO_EVIDENCE_DIR ?? root, "desktop-inbox.png"),
    });
  } finally {
    try {
      await app?.close();
    } finally {
      try {
        if (started) core("server", "stop");
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }
});
