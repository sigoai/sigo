import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type ElectronApplication, type Page } from "@playwright/test";

import { findServingHostDaemon } from "../../apps/desktop/src/host-daemon-client.ts";
import { inboxEntryIdentity } from "../../contexts/terminals/src/contract.ts";
import { cleanUp, seedSinglePaneSpace, startCore, type FixtureAgent } from "./core-fixture.ts";
import {
  findLocalTerminal,
  readLocalInboxEntry,
  terminalPagePath,
} from "./desktop-daemon-client.ts";
import { launchDesktop } from "./desktop-fixture.ts";
import { runSigoCapture } from "./host-daemon-fixture.ts";
import { localOwnerFetch } from "./local-environment.ts";
import { seedTerminalKeyboardCalibration } from "./terminal-keyboard-fixture.ts";

// SIGO-162: One Environment service per computer (ADR-0014). The desktop window reaches Host daemon through the main process's
// Unix socket, while the local browser connects to the same Host daemon via its loopback page:
// a single arbiter handles Take control, Observing, and Inbox marks. On unexpected Host daemon exit, the host restarts it with backoff and the page reconnects to the same terminal without reloading.
// Assert external outcomes: UI text on both sides, probe keys, and the Inbox read over each side's own transport.

test.setTimeout(120_000);

const PROBE = "single-probe";
/** Needs you remains unread while its pane is visible, so the browser can exercise the explicit read action. */
const AGENT: FixtureAgent = { state: "blocked", createdMs: 1_000, statusMs: 2_000, turn: 1 };

function hex(text: string) {
  return Buffer.from(text).toString("hex");
}

/** PID of the Desktop-managed Rust Host daemon process for this state directory. */
async function hostDaemonPids(stateDir: string): Promise<number[]> {
  const holder = await findServingHostDaemon(stateDir, AbortSignal.timeout(1_500)).catch(
    () => undefined,
  );
  return holder?.host === "desktop" ? [holder.pid] : [];
}

/** Read whether the probe entry is marked read, as Desktop sees it over the Unix socket. */
async function probeRead(stateDirectory: string) {
  return (await readLocalInboxEntry(stateDirectory))?.mark.read;
}

/** Open the probe terminal page, focus the screen, and type text (first input takes control). */
async function typeInto(page: Page, path: string, text: string) {
  if (!(await page.getByRole("region", { name: "Terminal screen" }).isVisible())) {
    await page.evaluate((target) => {
      history.pushState(null, "", target);
      dispatchEvent(new PopStateEvent("popstate"));
    }, path);
  }
  const output = page.getByRole("region", { name: "Terminal screen" });
  await expect(output).toBeVisible({ timeout: 20_000 });
  await output.press("Enter");
  await page.keyboard.type(text);
}

/** Start t7 (with Agent state) using the core fixture under `$XDG_RUNTIME_DIR/herdr-core/` scanned locally by desktop. */
async function startProbeCore(root: string) {
  mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
  const core = await startCore(
    join(root, "core"),
    PROBE,
    join(root, "herdr-core", "default.sock"),
    {
      agent: AGENT,
    },
  );
  await seedSinglePaneSpace(core.socketPath);
  return core;
}

/** Path to the probe terminal page inside the desktop window (local environment id + fixture core id). */
async function probePath(stateDirectory: string) {
  let path: string | undefined;
  await expect(async () => {
    const terminal = await findLocalTerminal(stateDirectory);
    expect(terminal).toBeDefined();
    path = terminalPagePath(terminal!);
  }).toPass({ timeout: 20_000 });
  return path!;
}

test("desktop and local browser share one Host daemon for control arbitration and consistent Inbox marks @desktop", async ({
  browser,
}) => {
  test.skip(
    process.env.SIGO_TEST_DESKTOP !== "1",
    "Requires a graphical session able to run Electron.",
  );
  test.skip(
    !!process.env.SIGO_TEST_HC,
    "Inbox test requires fixture-reported agent status; real core probe does not report status.",
  );
  const root = mkdtempSync("/tmp/sigo-single-");
  const core = await startProbeCore(root);
  let app: ElectronApplication | undefined;
  const context = await browser.newContext();
  try {
    app = await launchDesktop(root);
    const desktop = await app.firstWindow({ timeout: 10_000 });
    const path = await probePath(join(root, "state"));

    // Local browser: ask `sigo open --print --json` for a single-use Local workbench link.
    const opened = JSON.parse(
      runSigoCapture({ PATH: process.env.PATH, SIGO_STATE_DIR: join(root, "state") }, [
        "open",
        "--print",
        "--json",
      ]).stdout,
    ) as { url?: string };
    if (!opened.url)
      throw new Error("Desktop-managed Host daemon did not return a Local workbench URL.");
    const page = await context.newPage();
    const localUrl = new URL(opened.url);
    // Seed Web exit-key calibration per SIGO-228 first; otherwise terminal input ignores keystrokes.
    await seedTerminalKeyboardCalibration(page, new URL(localUrl.href).origin);
    await page.goto(localUrl.href);
    await expect(page.getByRole("region", { name: "Tab bar" })).toBeVisible({ timeout: 20_000 });
    // An online computer's header names its status for screen readers only (decision 0149).
    await expect(
      page.locator('[data-slot="computer-spaces"]').getByText("Online", { exact: true }),
    ).toBeAttached({ timeout: 20_000 });

    // Single writer for Inbox marks: marking read over loopback proto mux is reflected as read when desktop queries via Unix socket protocol.
    const loopbackOwner = await localOwnerFetch(join(root, "state"), localUrl.origin);
    const loopbackProbeRead = async () => {
      const response = await loopbackOwner("/api/inbox", {});
      const inbox = (await response.json()) as {
        entries: { reference: { address: string }; mark: { read: boolean } }[];
      };
      return inbox.entries.find(({ reference }) => reference.address === "t7")?.mark.read;
    };
    await expect.poll(() => probeRead(join(root, "state")), { timeout: 15_000 }).toBe(false);
    await expect.poll(loopbackProbeRead, { timeout: 15_000 }).toBe(false);
    const markResponse = await loopbackOwner("/api/inbox/mark", {
      mark: { action: "read", entry: await probeInboxIdentity(join(root, "state")) },
    });
    expect(markResponse.status).toBe(200);
    await expect.poll(() => probeRead(join(root, "state")), { timeout: 15_000 }).toBe(true);
    expect(await loopbackProbeRead()).toBe(true);

    // Type from each side once: Take control is arbitrated inside the same Host daemon.
    // Desktop types first: input reaches the probe.
    await typeInto(desktop, path, "D");
    await expect
      .poll(async () => (await core.probe()).keys, { timeout: 15_000 })
      .toContain(hex("D"));
    // Browser types next: the same Host daemon revokes desktop's input control, and desktop pane shows "Another pane just typed".
    await typeInto(page, path, "B");
    await expect
      .poll(async () => (await core.probe()).keys, { timeout: 15_000 })
      .toContain(hex("B"));
    await expect(desktop.locator('[data-slot="pane-other-input"]')).toHaveText(
      "Another pane just typed",
    );
    // Desktop takes control back: browser similarly sees input from elsewhere.
    await desktop.getByRole("region", { name: "Terminal screen" }).press("Enter");
    await desktop.keyboard.type("C");
    await expect
      .poll(async () => (await core.probe()).keys, { timeout: 15_000 })
      .toContain(hex("C"));
    await expect(page.locator('[data-slot="pane-other-input"]')).toHaveText(
      "Another pane just typed",
    );
  } finally {
    await cleanUp(
      () => context.close(),
      () => app?.close(),
      () => core.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

/** Probe Inbox entry identity (needed by the mark endpoint). */
async function probeInboxIdentity(stateDirectory: string) {
  const entry = await readLocalInboxEntry(stateDirectory);
  if (!entry) throw new Error("Probe terminal not found in the Inbox.");
  return inboxEntryIdentity(entry);
}

test("killing Host daemon briefly disconnects then auto-reconnects to the same terminal without reloading the page, preserving layout and drafts @desktop", async () => {
  test.skip(
    process.env.SIGO_TEST_DESKTOP !== "1",
    "Requires a graphical session able to run Electron.",
  );
  const root = mkdtempSync("/tmp/sigo-restart-");
  const core = await startProbeCore(root);
  let app: ElectronApplication | undefined;
  try {
    app = await launchDesktop(root);
    const desktop = await app.firstWindow({ timeout: 10_000 });
    const path = await probePath(join(root, "state"));
    await typeInto(desktop, path, "1");
    await expect
      .poll(async () => (await core.probe()).keys, { timeout: 15_000 })
      .toContain(hex("1"));

    // Page state marker (lost on reload) and half-typed command-palette query as a page draft kept open across restart.
    await desktop.evaluate(() => Reflect.set(window, "sigoRestartMarker", true));
    await desktop.getByRole("button", { name: "Jump to terminal or Space" }).click();
    const palette = desktop.getByRole("combobox");
    await expect(palette).toBeVisible();
    await palette.fill("single");

    const stateDir = join(root, "state");
    const [pid] = await hostDaemonPids(stateDir);
    if (!pid) throw new Error("No managed Host daemon process found.");
    process.kill(pid, "SIGKILL");
    // Host restarts with backoff (1s initially): a new Host daemon process appears.
    await expect
      .poll(async () => (await hostDaemonPids(stateDir)).filter((next) => next !== pid), {
        timeout: 20_000,
      })
      .toHaveLength(1);

    // Page did not reload: marker, half-typed query, and current terminal page remain; closing palette and typing again sends input to the same probe.
    expect(await desktop.evaluate(() => Reflect.get(window, "sigoRestartMarker"))).toBe(true);
    await expect(palette).toHaveValue("single");
    await desktop.keyboard.press("Escape");
    await expect(palette).toHaveValue("");
    await desktop.keyboard.press("Escape");
    await expect(palette).toHaveCount(0);
    expect(new URL(desktop.url()).pathname).toBe(path.split("/terminals/")[0]);
    await expect
      .poll(
        async () => {
          await desktop.getByRole("region", { name: "Terminal screen" }).press("Enter");
          await desktop.keyboard.type("2");
          return (await core.probe()).keys;
        },
        { timeout: 30_000, intervals: [1_000] },
      )
      .toContain(hex("2"));
    await expect(desktop.getByRole("region", { name: "Can't reach local core" })).toHaveCount(0);
  } finally {
    await cleanUp(
      () => app?.close(),
      () => core.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
