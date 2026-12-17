import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { layoutRpc } from "./core-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";
import { decodePng } from "./png-pixels.ts";
import { webKeyboardExpectationsFor } from "./web-keyboard-expectations.ts";

// G3 (SIGO-104): Pane header chrome (status icon, title, agent name, cols x rows, control capsule) and waiting-for-reply bar.
// Expectations come from independent sources: agent name and state are reported by the probe via OSC 7501, grid dimensions come from `hc get`, layout is written directly to
// core's herdr-app document, and "N more need you" is cross-checked against the sidebar badge. Targets Local workbench (Local owner, ADR-0014); Desktop shares the same Host daemon API and is not run separately.

const hc = process.env.SIGO_TEST_HC;

const PROBE = String.raw`
import sys
def report(fields): print('\x1b]7501;' + fields + '\x1b\\', end='', flush=True)
for line in sys.stdin:
    command = line.strip()
    if command == 'a': report('state=blocked:app=codex:kind=question')
    elif command == 'b': report('state=blocked:kind=question')
    elif command == 'w': report('state=working')
    elif command == 'q': sys.exit(0)
`;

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
  writeFileSync(join(root, "probe.py"), PROBE);
  const run = (name: string) =>
    (
      JSON.parse(
        core(
          "run",
          "--bg",
          "--no-parent",
          "--no-notify",
          "--name",
          name,
          "python3",
          "-u",
          join(root, "probe.py"),
        ),
      ) as { address: string }
    ).address;
  return {
    /** Start core and two probes: `ask` reports with an agent type; `plain` does not. */
    start() {
      core("server", "start");
      return { ask: run("ask"), plain: run("plain") };
    },
    report(address: string, command: string) {
      core("keys", address, command, "enter");
    },
    /** Actual cols x rows recorded by core. */
    grid(address: string) {
      const { cols, rows } = JSON.parse(core("get", address, "--json")) as {
        cols: number;
        rows: number;
      };
      return `${cols}×${rows}`;
    },
    stop() {
      core("server", "stop");
    },
  };
}

type Core = ReturnType<typeof isolatedCore>;

/** One Space, one Tab, with two side-by-side Panes each hosting a probe Terminal. */
async function writeLayout(socketPath: string, ask: string, plain: string) {
  const { version } = (await layoutRpc(socketPath, "doc.get")).result as { version: number };
  const value = {
    spaces: [
      {
        id: "sp-alpha",
        name: "alpha",
        folder: "",
        tabs: [
          {
            id: "tb-alpha",
            name: "Main",
            root: {
              type: "row",
              id: "tb-alpha",
              children: [
                { id: "p-ask", type: "block", content: { terminal: ask } },
                { id: "p-plain", type: "block", content: { terminal: plain } },
              ],
            },
          },
        ],
      },
    ],
  };
  const reply = await layoutRpc(socketPath, "doc.set", { version, value });
  expect(reply.result).toEqual({ version: version + 1 });
}

const pane = (page: Page, title: string) =>
  page.locator('[data-slot="pane-card"]').filter({
    has: page.locator('[data-slot="pane-title"]', { hasText: new RegExp(`^${title}$`) }),
  });

/** Shared assertions for both clients: header fields, reply bar matching badge, reactive state updates, and core-matching grid after implicit Take control. */
async function checkPanes(page: Page, core: Core, terminals: { ask: string; plain: string }) {
  const sidebar = page.getByRole("complementary", { name: "Sidebar" });
  const ask = pane(page, "ask");
  const plain = pane(page, "plain");
  await expect(ask).toBeVisible({ timeout: 20_000 });
  await expect(plain).toBeVisible();

  // Status icon and agent name: show "codex" when reported, omit subtitle when unreported.
  await expect(ask.locator('[data-slot="status-dot"]')).toHaveAttribute("data-tone", "attention", {
    timeout: 15_000,
  });
  await expect(plain.locator('[data-slot="status-dot"]')).toHaveAttribute("data-tone", "attention");
  await expect(ask.locator('[data-slot="pane-subtitle"]')).toHaveText("codex");
  await expect(plain.locator('[data-slot="pane-subtitle"]')).toHaveCount(0);

  // The DOM icon is transparent after handoff. Sample the lower half of its box to catch a truncated canvas icon.
  await expect(page.locator("[data-canvas-chrome]")).toBeVisible();
  const codexMark = ask.getByRole("img", { name: "Codex", exact: true });
  await expect(codexMark).toHaveCSS("opacity", "0");
  await expect
    .poll(
      async () => {
        const { at, width, height } = decodePng(await codexMark.screenshot({ scale: "css" }));
        const y = Math.floor(height * 0.75);
        return Array.from({ length: width }, (_, x) => at(x, y)).some(
          ([r, g, b]) => b > r + 40 && b > g + 40,
        );
      },
      { message: "The canvas paints the lower part of the Codex mark" },
    )
    .toBe(true);

  // Cols x rows match core; no Take control button, Observing/read-only badge, or "This computer" label.
  for (const [frame, address] of [
    [ask, terminals.ask],
    [plain, terminals.plain],
  ] as const) {
    // Read both sides on every poll: the page takes control at its pane size after the first paint, so a single `hc get`
    // taken up front can still hold core's initial size.
    await expect
      .poll(
        async () =>
          (await frame.locator('[data-slot="pane-grid"]').textContent()) === core.grid(address),
      )
      .toBe(true);
    await expect(frame.getByRole("button", { name: "Take control", exact: true })).toHaveCount(0);
    await expect(frame.getByText("Read-only", { exact: true })).toHaveCount(0);
    await expect(frame.getByText("This computer", { exact: true })).toHaveCount(0);
  }

  // Both need attention: Needs you header shows 2, collapsing Inbox reveals badge 2, and each pane's reply bar shows "1 more needs you".
  const inboxToggle = sidebar
    .locator('[data-slot="sidebar-inbox"]')
    .getByRole("button", { name: /^Inbox/ });
  await expect(sidebar.getByRole("button", { name: "Needs you 2" })).toBeVisible();
  await inboxToggle.click();
  await expect(sidebar.getByLabel("2 items need you")).toBeVisible();
  await inboxToggle.click();
  // The pane bar always offers a Next button; next-attention has no default chord, so it shows no key hint unless the user binds one.
  const nextHint = (await webKeyboardExpectationsFor(page)).hint("next-attention");
  for (const frame of [ask, plain]) {
    const bar = frame.locator('[data-slot="pane-attention"]');
    await expect(bar).toContainText(/^Waiting for reply · (just now|\d+ min)/);
    await expect(bar).toContainText("1 more needs you");
    const next = bar.locator('[data-slot="pane-next-button"]');
    await expect(next).toHaveText(nextHint ? `Next${nextHint}` : "Next");
  }

  // Plain transitions to In progress: its reply bar disappears, ask's bar drops "more need", and collapsed badge updates to 1.
  await page.emulateMedia({ reducedMotion: "no-preference" });
  core.report(terminals.plain, "w");
  await expect(plain.locator('[data-slot="status-dot"]')).toHaveAttribute("data-tone", "active", {
    timeout: 15_000,
  });
  await expect(plain.locator('[data-slot="pane-attention"]')).toHaveCount(0);
  await expect(sidebar.getByRole("button", { name: "Needs you 1" })).toBeVisible();
  const activeGroup = sidebar.getByRole("region", { name: "In progress" });
  // The Inbox shows In progress as a braille spinner driven by the shared 3 FPS clock: no CSS animation, the frame advances.
  const inboxSpinner = activeGroup.locator('[data-slot="status-spinner"]');
  await expect(inboxSpinner).toBeVisible();
  await expect(activeGroup.locator('[data-slot="status-ping"]')).toHaveCount(0);
  const firstFrame = await inboxSpinner.getAttribute("data-frame");
  await expect(inboxSpinner).not.toHaveAttribute("data-frame", firstFrame ?? "");
  // The pane header shows the same spinner, lifted above the canvas title bar, which leaves the In progress glyph box empty.
  const paneSpinner = plain.locator('[data-slot="status-spinner"]');
  await expect(paneSpinner).toBeVisible();
  await expect(page.locator("[data-canvas-chrome]")).toBeVisible();
  const x = (await paneSpinner.boundingBox())?.x;
  expect(x).toBeDefined();
  // Browser font metrics can differ from canvas Inter. Changing hidden DOM text widths must leave the spinner anchored to the painted title.
  const fontOverride = await page.addStyleTag({
    content: '[data-slot="pane-title"] { font-size: 2em }',
  });
  expect((await paneSpinner.boundingBox())?.x).toBe(x);
  await fontOverride.evaluate((style) => {
    style.parentNode?.removeChild(style);
  });
  await expect(plain.locator('[data-slot="status-ping"]')).toHaveCount(0);
  await activeGroup.getByRole("button", { name: "In progress 1" }).click();
  await expect(inboxSpinner).toHaveCount(0);
  await activeGroup.getByRole("button", { name: "In progress 1" }).click();
  await expect(inboxSpinner).toBeVisible();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(inboxSpinner).toBeHidden();
  await expect(activeGroup.locator('[data-slot="status-dot"]')).toBeVisible();
  await inboxToggle.click();
  await expect(sidebar.getByLabel("1 item needs you")).toBeVisible();
  await inboxToggle.click();
  await expect(ask.locator('[data-slot="pane-attention"]')).not.toContainText("more need");

  // Take control at pane dimensions on open (ADR-0016), keys delivered directly; header grid matches `hc get`.
  const output = ask.getByRole("region", { name: "Terminal screen" });
  await output.press("Enter");
  await page.keyboard.type("x");
  await expect
    .poll(
      async () =>
        (await ask.locator('[data-slot="pane-grid"]').textContent()) === core.grid(terminals.ask),
      { timeout: 15_000 },
    )
    .toBe(true);
  return {
    askGrid: core.grid(terminals.ask),
    plainGrid: core.grid(terminals.plain),
  };
}

test("local workbench: pane header shows status, agent name, and core grid; typing takes control and waiting bar matches Inbox", async ({
  page,
}) => {
  test.skip(!hc, "需要隔离的真实 hc");
  test.setTimeout(180_000);
  const root = mkdtempSync("/tmp/sigo-pane-chrome-");
  const socket = join(root, "hc.sock");
  const core = isolatedCore(root, socket);
  let local: LocalEnvironment | undefined;
  let started = false;
  try {
    const terminals = core.start();
    started = true;
    core.report(terminals.ask, "a");
    core.report(terminals.plain, "b");
    await writeLayout(socket, terminals.ask, terminals.plain);
    local = await startLocalEnvironment({ root, coreSocket: socket });
    await local.signIn(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(local.href);
    const grids = await checkPanes(page, core, terminals);
    await page.screenshot({
      path: join(process.env.SIGO_EVIDENCE_DIR ?? root, "web-pane-chrome.png"),
    });
    console.log("本机页面窗格标题栏", { ...terminals, ...grids });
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
