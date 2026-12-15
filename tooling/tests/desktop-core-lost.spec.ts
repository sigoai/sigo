import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { z } from "zod";

import { captureScreen, layoutRpc } from "./core-fixture.ts";
import { launchDesktop } from "./desktop-fixture.ts";
import { nativeKey } from "./desktop-keyboard.ts";

// G6b (SIGO-108) & SIGO-404 (Decision 0080): When the local core disconnects, a banner overlays the dimmed last frame (DeskStateCoreLost), reconnects with exponential backoff,
// "View connection log" opens the log, and once core recovers the banner disappears and panes reattach to the terminal stream. First launch opens the workbench directly with no welcome page:
// DeskStateEmptyWork shows "No terminals yet" (when core has no terminals) or "herdr-core not found" (when no core is running), keeping sidebar and Settings usable.
// The core is isolated (temporary HOME/XDG, explicit socket) and stopped when the test finishes.

const hc = process.env.SIGO_TEST_HC;
// Account service is out of scope here: pass an unreachable origin so desktop runs locally only.
const noService = new URL("http://127.0.0.1:9");

let root: string | undefined;
let app: ElectronApplication | undefined;
let coreRunning = false;

/** Isolated core: place the socket under `$XDG_RUNTIME_DIR/herdr-core` scanned locally by desktop. */
function isolatedCore(directory: string) {
  const socket = join(directory, "herdr-core", "default.sock");
  const home = join(directory, "core-home");
  const env = {
    PATH: process.env.PATH ?? "",
    HOME: home,
    HC_SOCKET: socket,
    XDG_RUNTIME_DIR: home,
    XDG_CONFIG_HOME: home,
    XDG_STATE_HOME: home,
    XDG_DATA_HOME: home,
    XDG_CACHE_HOME: home,
  };
  const run = (...args: string[]) =>
    execFileSync(hc!, args, { env, cwd: home, encoding: "utf8", timeout: 15_000 });
  let pid: number | undefined;
  let frozen = false;
  return {
    socket,
    start() {
      mkdirSync(join(directory, "herdr-core"), { recursive: true, mode: 0o700 });
      mkdirSync(home, { recursive: true, mode: 0o700 });
      run("server", "start");
      coreRunning = true;
    },
    stop() {
      if (!coreRunning) return;
      if (frozen) this.thaw();
      run("server", "stop");
      coreRunning = false;
    },
    /** Freeze the core process (SIGSTOP): socket and terminal process stay alive, but core stops responding and directory reads time out after 3s. */
    freeze() {
      pid = (JSON.parse(run("server", "status", "--json")) as { pid: number }).pid;
      process.kill(pid, "SIGSTOP");
      frozen = true;
    },
    thaw() {
      if (pid) process.kill(pid, "SIGCONT");
      frozen = false;
    },
    /** Start a terminal that prints fixed text then echoes input verbatim; return its address. */
    terminal(name: string, text: string) {
      const reply = run(
        "run",
        "--bg",
        "--no-parent",
        "--no-notify",
        "--name",
        name,
        "/bin/sh",
        "-c",
        `printf '%s\\n' '${text}'; exec cat`,
      );
      return (JSON.parse(reply) as { address: string }).address;
    },
    run,
  };
}

/** Put one Space and one pane showing the given terminal into the layout. */
async function writeLayout(socket: string, address: string) {
  const { version } = (await layoutRpc(socket, "doc.get")).result as { version: number };
  const value = {
    spaces: [
      {
        id: "sp-lost",
        name: "lost",
        folder: "",
        tabs: [
          {
            id: "tb-lost",
            name: "Main",
            root: { id: "p-lost", type: "block", content: { terminal: address } },
          },
        ],
      },
    ],
  };
  const reply = await layoutRpc(socket, "doc.set", { version, value });
  expect(reply.result).toEqual({ version: version + 1 });
}

let stopCore: (() => void) | undefined;

test.afterEach(async () => {
  try {
    await app?.close();
  } finally {
    try {
      stopCore?.();
    } finally {
      if (root) rmSync(root, { recursive: true, force: true });
      app = undefined;
      root = undefined;
      stopCore = undefined;
    }
  }
});

const evidence = (name: string) => join(process.env.SIGO_EVIDENCE_DIR ?? root!, name);

async function opacity(page: Page, selector: string) {
  return page
    .locator(selector)
    .first()
    .evaluate((element) => getComputedStyle(element).opacity);
}

test("desktop local core disconnect moves from grace to reconnecting to Retry and clears on recovery @desktop", async () => {
  test.skip(
    process.env.SIGO_TEST_DESKTOP !== "1" || !hc,
    "需要可运行 Electron 的图形会话及隔离测试用的 hc。",
  );
  test.setTimeout(120_000);
  root = mkdtempSync("/tmp/sigo-core-lost-");
  const core = isolatedCore(root);
  stopCore = () => core.stop();
  core.start();
  const address = core.terminal("lost-probe", "SIGO LAST FRAME");
  await writeLayout(core.socket, address);

  app = await launchDesktop(root, noService);
  const page = await app.firstWindow({ timeout: 10_000 });
  await page.setViewportSize({ width: 1440, height: 900 });
  // Install the screen-capture hook before page load, then reload once for it to take effect.
  const screen = await captureScreen(page);
  await page.reload();
  const pane = page.locator('[data-slot="pane-card"]');
  await expect(pane).toHaveCount(1, { timeout: 20_000 });
  await expect.poll(() => screen(pane.locator("canvas")), { timeout: 20_000 }).toContain("FRAME");
  expect(await opacity(page, ".workbench-tree")).toBe("1");

  // At first the workbench stays visually unchanged, showing a single neutral notice after three seconds.
  await page.clock.install();
  core.freeze();
  const outage = page.locator('.workbench-layer[data-connection-notice="grace"]');
  await expect(outage).toHaveCount(1, { timeout: 20_000 });
  await expect(page.getByText("Terminal connection closed.")).toHaveCount(0);
  await expect(page.locator('[data-slot="workbench-connection-banner"]')).toHaveCount(0);
  expect(await opacity(page, ".workbench-tree")).toBe("1");
  await page.screenshot({ path: evidence("desktop-core-grace.png") });
  await page.clock.fastForward(3_000);
  const reconnecting = page.getByRole("status").filter({ hasText: /^Reconnecting…$/ });
  await expect(reconnecting).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Retry", exact: true })).toHaveCount(0);
  await expect(page.getByText("Inbox disconnected", { exact: false })).toHaveCount(0);
  await expect(page.getByText("Terminal connection closed.")).toHaveCount(0);
  await expect(page.locator(".workbench-tree").first()).toHaveCSS("opacity", "0.75");
  await page.screenshot({ path: evidence("desktop-core-reconnecting.png") });

  await page.clock.fastForward(27_000);
  const lost = page.getByRole("region", { name: "Can't reach local core" });
  await expect(lost).toBeVisible({ timeout: 20_000 });
  await expect(lost.getByRole("alert")).toContainText(`${core.socket} is not responding`, {
    timeout: 10_000,
  });
  await expect
    .poll(() =>
      app!.evaluate(({ Menu }) => Menu.getApplicationMenu()?.getMenuItemById("new-space")?.enabled),
    )
    .toBe(false);
  const sidebarButton = page.getByRole("button", { name: "Jump to terminal or Space" });
  await sidebarButton.focus();
  await sidebarButton.evaluate((element) =>
    element.addEventListener("keydown", (event) => {
      if (event instanceof KeyboardEvent && event.key.toLowerCase() === "n")
        element.setAttribute("data-new-space-delivered", "true");
    }),
  );
  await nativeKey(app, "N", process.platform === "darwin" ? ["meta"] : ["control", "shift"]);
  await expect(sidebarButton).toHaveAttribute("data-new-space-delivered", "true");
  await expect(lost).toContainText(
    "Below is the view from before the disconnect; input is disabled.",
  );
  await expect(lost).toContainText(/Retried \d+ times?, next in \d+ s/, { timeout: 15_000 });
  await expect(pane).toHaveCount(1);
  const title = await pane.locator('[data-slot="pane-title"]').boundingBox();
  if (!title) throw new Error("The disconnected pane title is unavailable.");
  await page.mouse.dblclick(title.x + title.width / 2, title.y + title.height / 2);
  await expect(page.getByRole("textbox", { name: /^Rename pane / })).toHaveCount(0);
  await expect(pane.locator("canvas")).toBeVisible();
  expect(await screen(pane.locator("canvas"))).toContain("FRAME");
  expect(await opacity(page, ".workbench-tree")).toBe("0.75");
  // Sidebar and footer stay usable.
  await expect(page.getByLabel("Footer").getByRole("link", { name: "Settings" })).toBeVisible();
  expect(await opacity(page, ".workbench-sidebar")).toBe("1");
  await page.screenshot({ path: evidence("desktop-core-lost.png") });

  await expect(lost.getByRole("button", { name: "Retry", exact: true })).toHaveCount(1);

  // Connection log dialog lists entries newest first.
  await page.getByRole("button", { name: "View connection log" }).click();
  const log = page.getByRole("dialog", { name: "Connection log" });
  const entries = log.getByRole("list", { name: "Connection entries" }).getByRole("listitem");
  await expect(entries.first()).toContainText("Unreachable");
  await expect(entries.first()).toContainText(core.socket);
  await expect(entries.last()).toContainText("Connected");
  await expect(entries.last()).toContainText(core.socket);
  await page.screenshot({ path: evidence("desktop-core-log.png") });
  await log.getByRole("button", { name: "Close" }).click();
  await expect(log).toHaveCount(0);

  // Core recovers: without clicking a button, backoff reconnect reads the directory, clears the banner, undims the pane, and reattaches the same terminal stream:
  // input sent after recovery echoes onto the screen.
  core.thaw();
  await expect(lost).toHaveCount(0, { timeout: 40_000 });
  expect(await opacity(page, ".workbench-tree")).toBe("1");
  await expect.poll(() => screen(pane.locator("canvas")), { timeout: 20_000 }).toContain("FRAME");
  core.run("send", address, "SIGO BACK AGAIN");
  await expect.poll(() => screen(pane.locator("canvas")), { timeout: 20_000 }).toContain("AGAIN");
  await page.screenshot({ path: evidence("desktop-core-recovered.png") });
});

test("desktop first launch with core and no terminals opens workbench directly without auto-creating a terminal @desktop", async () => {
  test.skip(
    process.env.SIGO_TEST_DESKTOP !== "1" || !hc,
    "Requires a graphical session able to run Electron and an isolated hc binary.",
  );
  test.setTimeout(90_000);
  root = mkdtempSync("/tmp/sigo-empty-work-");
  const core = isolatedCore(root);
  stopCore = () => core.stop();
  core.start();

  app = await launchDesktop(root, noService);
  const page = await app.firstWindow({ timeout: 10_000 });
  await page.setViewportSize({ width: 1440, height: 900 });

  const empty = page.getByRole("region", { name: "No terminals yet" });
  await expect(empty).toBeVisible({ timeout: 20_000 });
  await expect(empty).toContainText(
    "Terminals run on this computer and keep running when you close Sigo.",
  );
  await expect(empty.getByRole("button", { name: "New terminal" })).toBeVisible();
  await expect(page.getByRole("main", { name: "Welcome to Sigo" })).toHaveCount(0);
  await expect(page.getByRole("complementary", { name: "Sidebar" })).toBeVisible();
  expect(existsSync(join(root, "state", "onboarding.json"))).toBe(false);
  // Nothing is created automatically on first launch.
  const listed = z
    .object({ terminals: z.array(z.unknown()) })
    .parse(JSON.parse(core.run("ls", "--json")));
  expect(listed.terminals).toHaveLength(0);
  await page.screenshot({ path: evidence("desktop-empty-no-terminals.png") });

  // Clicking "New terminal" creates the first Space, Tab, and live terminal pane.
  await empty.getByRole("button", { name: "New terminal" }).click();
  await expect(page.locator('[data-slot="pane-card"]')).toHaveCount(1, { timeout: 20_000 });
  await expect(empty).toHaveCount(0);
});

test("desktop first launch without core shows herdr-core not found with usable sidebar and Settings @desktop", async () => {
  test.skip(
    process.env.SIGO_TEST_DESKTOP !== "1" || !hc,
    "Requires a graphical session able to run Electron and an isolated hc binary.",
  );
  test.setTimeout(90_000);
  root = mkdtempSync("/tmp/sigo-no-core-");
  const core = isolatedCore(root);
  stopCore = () => core.stop();

  app = await launchDesktop(root, noService);
  const page = await app.firstWindow({ timeout: 10_000 });
  await page.setViewportSize({ width: 1440, height: 900 });

  const empty = page.getByRole("region", { name: "herdr-core not found" });
  await expect(empty).toBeVisible({ timeout: 20_000 });
  await expect(empty).toContainText(
    "Sigo looks for the default core at ~/.local/state/herdr/core.sock. Start herdr-core, or choose another core in Settings.",
  );
  await expect(empty.getByRole("button", { name: "Find again" })).toBeVisible();
  await expect(empty.getByRole("button", { name: "Choose core in Settings" })).toBeVisible();
  await expect(page.getByRole("main", { name: "Welcome to Sigo" })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Can't reach local core" })).toHaveCount(0);
  await expect(page.getByRole("complementary", { name: "Sidebar" })).toBeVisible();
  expect(await opacity(page, ".workbench-sidebar")).toBe("1");
  expect(existsSync(join(root, "state", "onboarding.json"))).toBe(false);
  await page.screenshot({ path: evidence("desktop-empty-no-core.png") });

  // Choose core in Settings opens Settings > General with unreachable Local core actions.
  await empty.getByRole("button", { name: "Choose core in Settings" }).click();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await expect(dialog).toBeVisible();
  await expect(
    dialog.getByRole("navigation", { name: "Settings" }).getByRole("link", { name: "General" }),
  ).toHaveAttribute("aria-current", "page");
  const coreCard = dialog.getByRole("region", { name: "Local core" });
  await expect(coreCard).toContainText("herdr-core not found");
  await expect(coreCard.getByRole("button", { name: "Find again" })).toBeVisible();
  await expect(coreCard.getByRole("button", { name: "Choose core" })).toBeVisible();

  // Account entry stays usable while core is missing.
  await dialog
    .getByRole("navigation", { name: "Settings" })
    .getByRole("link", { name: "Not Signed In Account" })
    .click();
  await expect(
    dialog
      .getByRole("navigation", { name: "Settings" })
      .getByRole("link", { name: "Not Signed In Account" }),
  ).toHaveAttribute("aria-current", "page");
  await dialog.getByRole("button", { name: "Close settings" }).click();
  await expect(dialog).toHaveCount(0);

  // Clicking Find again before core starts stays on the empty state cleanly.
  await empty.getByRole("button", { name: "Find again" }).click();
  await expect(empty).toBeVisible();

  // Start core with an existing terminal: Find again (or background retry) transitions directly to the terminal.
  core.start();
  const address = core.terminal("found-probe", "SIGO FOUND CORE");
  await writeLayout(core.socket, address);
  if (await empty.isVisible()) {
    await empty
      .getByRole("button", { name: "Find again" })
      .click()
      .catch(() => {
        // Background retry may have already connected and cleared the empty state.
      });
  }
  await expect(page.locator('[data-slot="pane-card"]')).toHaveCount(1, { timeout: 20_000 });
  await expect(empty).toHaveCount(0);
});

test("desktop first launch with existing terminals opens workbench directly @desktop", async () => {
  test.skip(
    process.env.SIGO_TEST_DESKTOP !== "1" || !hc,
    "Requires a graphical session able to run Electron and an isolated hc binary.",
  );
  test.setTimeout(90_000);
  root = mkdtempSync("/tmp/sigo-direct-workbench-");
  const core = isolatedCore(root);
  stopCore = () => core.stop();
  core.start();
  const address = core.terminal("direct-probe", "SIGO DIRECT");
  await writeLayout(core.socket, address);

  app = await launchDesktop(root, noService);
  const page = await app.firstWindow({ timeout: 10_000 });
  await page.setViewportSize({ width: 1440, height: 900 });

  await expect(page.locator('[data-slot="pane-card"]')).toHaveCount(1, { timeout: 20_000 });
  await expect(page.getByRole("main", { name: "Welcome to Sigo" })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "No terminals yet" })).toHaveCount(0);
  expect(existsSync(join(root, "state", "onboarding.json"))).toBe(false);
});
