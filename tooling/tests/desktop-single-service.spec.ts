import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type ElectronApplication, type Page } from "@playwright/test";

import {
  issueLocalOwnerToken,
  localWorkbenchUrl,
  readLocalCredential,
} from "../../contexts/access/src/server.ts";
import { inboxEntryIdentity, inboxEntrySchema } from "../../contexts/terminals/src/contract.ts";
import { cleanUp, seedSinglePaneSpace, startCore, type FixtureAgent } from "./core-fixture.ts";
import { launchDesktop } from "./desktop-fixture.ts";
import { seedTerminalKeyboardCalibration } from "./terminal-keyboard-fixture.ts";

// SIGO-162: One Environment service per computer (ADR-0014). The desktop window connects to Host daemon in the utility process via `sigo-local://`
// and main-process loopback forwarding, while the local browser connects to the same Host daemon via its loopback page:
// a single arbiter handles Take control, Observing, and Inbox marks. On unexpected Host daemon exit, the host restarts it with backoff and the page reconnects to the same terminal without reloading.
// Assert external outcomes: UI text on both sides, probe keys, and `/api/inbox` read by each side over its own transport.

test.setTimeout(120_000);

const PROBE = "single-probe";
/** Needs you remains unread while its pane is visible, so the browser can exercise the explicit read action. */
const AGENT: FixtureAgent = { state: "blocked", createdMs: 1_000, statusMs: 2_000, turn: 1 };

function hex(text: string) {
  return Buffer.from(text).toString("hex");
}

/** PIDs of desktop-managed Host daemon utility processes. */
function hostDaemonPids(app: ElectronApplication) {
  return app.evaluate(({ app: electronApp }) =>
    electronApp
      .getAppMetrics()
      .filter((metric) => metric.type === "Utility" && metric.name === "Sigo Host daemon")
      .map((metric) => metric.pid),
  );
}

/** Read whether the probe entry in `/api/inbox` is marked read via each page's own transport (protocol for desktop, same-origin loopback for browser). */
function probeRead(page: Page) {
  return page.evaluate(async () => {
    const response = await fetch("/api/inbox", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    const inbox = (await response.json()) as {
      entries: { reference: { address: string }; mark: { read: boolean } }[];
    };
    return inbox.entries.find(({ reference }) => reference.address === "t7")?.mark.read;
  });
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
async function probePath(page: Page) {
  let path: string | undefined;
  await expect(async () => {
    const directory = (await page.evaluate(async () => {
      const response = await fetch("/api/terminals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      return response.json();
    })) as { environmentId: string; cores: { coreId: string; terminals: { address: string }[] }[] };
    const core = directory.cores.find(({ terminals }) =>
      terminals.some(({ address }) => address === "t7"),
    );
    expect(core).toBeDefined();
    path = `/computers/${directory.environmentId}/terminals/${core!.coreId}/t7`;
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
    const path = await probePath(desktop);

    // Local browser: read the local credential from the state dir like `sigo open`, issue a one-time token, and open the same Host daemon's local page.
    const credential = readLocalCredential(join(root, "state"));
    if (!credential)
      throw new Error("Desktop-managed Host daemon did not write a local credential.");
    const page = await context.newPage();
    const localUrl = localWorkbenchUrl(credential, issueLocalOwnerToken(credential));
    // Seed Web exit-key calibration per SIGO-228 first; otherwise terminal input ignores keystrokes.
    await seedTerminalKeyboardCalibration(page, new URL(localUrl.href).origin);
    await page.goto(localUrl.href);
    await expect(page.getByRole("region", { name: "Tab bar" })).toBeVisible({ timeout: 20_000 });
    // An online computer's header names its status for screen readers only (decision 0149).
    await expect(
      page.locator('[data-slot="computer-spaces"]').getByText("Online", { exact: true }),
    ).toBeAttached({ timeout: 20_000 });

    // Single writer for Inbox marks: marking read in browser is reflected as read when desktop queries via protocol.
    await expect.poll(() => probeRead(desktop), { timeout: 15_000 }).toBe(false);
    await expect.poll(() => probeRead(page), { timeout: 15_000 }).toBe(false);
    const marked = await page.evaluate(
      async (entry) => {
        const response = await fetch("/api/inbox/mark", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mark: { action: "read", entry } }),
        });
        return response.status;
      },
      await desktopInboxIdentity(desktop),
    );
    expect(marked).toBe(200);
    await expect.poll(() => probeRead(desktop), { timeout: 15_000 }).toBe(true);
    expect(await probeRead(page)).toBe(true);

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

/** Probe Inbox entry identity read by desktop over protocol (needed by the mark endpoint). */
async function desktopInboxIdentity(page: Page) {
  const entry = await page.evaluate(async () => {
    const response = await fetch("/api/inbox", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    const inbox = (await response.json()) as { entries: { reference: { address: string } }[] };
    return inbox.entries.find(({ reference }) => reference.address === "t7");
  });
  if (!entry) throw new Error("Probe terminal not found in desktop Inbox.");
  return inboxEntryIdentity(inboxEntrySchema.parse(entry));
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
    const path = await probePath(desktop);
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

    const [pid] = await hostDaemonPids(app);
    if (!pid) throw new Error("No managed Host daemon process found.");
    process.kill(pid, "SIGKILL");
    // Host restarts with backoff (1s initially): a new Host daemon process appears.
    await expect
      .poll(async () => (await hostDaemonPids(app!)).filter((next) => next !== pid), {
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
