import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type ElectronApplication } from "@playwright/test";
import { z } from "zod";

import { captureScreen, seedSinglePaneSpace, startCore } from "./core-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";
import { findLocalTerminal, readServingHolder, terminalPagePath } from "./desktop-daemon-client.ts";
import { launchDesktop } from "./desktop-fixture.ts";
import { compiledSigo, runHostDaemon, runSigoCapture } from "./host-daemon-fixture.ts";

// SIGO-995 (ADR-0068, ADR-0083, decision 0152): This computer in Settings explains a computer service that cannot start,
// and lists the modules that are degraded while everything else keeps working. The faults are real: a damaged lock store
// stops the compiled Host daemon from starting, and a damaged Bots store degrades it.

const doctorReport = z.object({
  checks: z.array(
    z.object({
      id: z.string(),
      code: z.string(),
      message: z.string(),
      next: z.string().optional(),
    }),
  ),
});

let root = "";
let app: ElectronApplication | undefined;
let daemon: ReturnType<typeof runHostDaemon> | undefined;
let core: Awaited<ReturnType<typeof startCore>> | undefined;

test.beforeEach(() => {
  test.skip(process.env.SIGO_TEST_DESKTOP !== "1", "Requires a GUI session that can run Electron.");
  root = mkdtempSync("/tmp/sg-health-");
  mkdirSync(join(root, "state"), { mode: 0o700 });
});

test.afterEach(async () => {
  try {
    await app?.close();
  } finally {
    await daemon?.stop();
    await core?.stop();
    if (root) rmSync(root, { recursive: true, force: true });
    app = undefined;
    daemon = undefined;
    core = undefined;
    root = "";
  }
});

/** The computer service's environment, with the directories that `launchDesktop` isolates. */
const serviceEnv = () => ({
  HOME: root,
  PATH: process.env.PATH,
  XDG_RUNTIME_DIR: root,
  XDG_CONFIG_HOME: root,
  XDG_STATE_HOME: root,
  XDG_DATA_HOME: root,
  XDG_CACHE_HOME: root,
  SIGO_STATE_DIR: join(root, "state"),
  SIGO_SERVICE_ORIGIN: "http://127.0.0.1:1",
  SIGO_DAEMON_MANAGED: "1",
  SIGO_DAEMON_RETRY_BASE_MS: "50",
});

test("This computer shows why the service failed to start, and the workbench opens once it recovers @desktop", async () => {
  test.setTimeout(120_000);
  const lock = join(root, "state", "instance.lock");
  writeFileSync(lock, "corrupt-instance-lock-header", { mode: 0o600 });
  for (let attempt = 0; attempt < 2; attempt += 1)
    expect(runSigoCapture(serviceEnv(), ["daemon", "run"]).code).toBe(1);

  const runtime = join(root, ".sigo-host", "runtime", "current");
  mkdirSync(runtime, { recursive: true, mode: 0o700 });
  symlinkSync(compiledSigo(), join(runtime, "sigo"));
  app = await launchDesktop(root, undefined, {
    env: { SIGO_DESKTOP_DAEMON_MODE: "external", SIGO_SERVICE_ORIGIN: "http://127.0.0.1:1" },
    launchTimeoutMs: 30_000,
  });
  const page = await app.firstWindow();
  await expect(page).toHaveURL("sigo-local://workbench/?settings=general", { timeout: 30_000 });
  const computer = page.getByRole("region", { name: "This computer" });
  await expect(computer).toContainText("Computer service needs attention", { timeout: 30_000 });
  await expect(computer).toContainText(/Sigo \S+ failed to start [2-9]\d* times/);
  await expect(computer).toContainText("store_corrupt");
  await expect(computer.locator("time")).toHaveAttribute("datetime", /^\d{4}-\d{2}-\d{2}T/);
  await expect(computer.getByRole("button", { name: "Copy details" })).toBeVisible();
  await expect(computer.getByRole("button", { name: "Go online" })).toBeEnabled();
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 900),
  );
  for (const theme of ["dark", "light"] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await recordDesignShot(page, {
      board: "DeskComputerOffline",
      state: { state: "startFailed" },
      theme,
    });
  }

  rmSync(lock);
  daemon = runHostDaemon(serviceEnv(), 20_000);
  await daemon.origin;
  // The window reloads by itself: no click. This computer stays open, now on top of the workbench.
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await expect(dialog.getByRole("region", { name: "This computer" })).toContainText(
    "Computer service is running",
    { timeout: 30_000 },
  );
  await dialog.press("Escape");
  await expect(page.getByLabel("Footer").getByRole("link", { name: /^Settings/ })).toBeVisible();
});

test("a degraded module is listed in Settings while terminals keep working @desktop", async () => {
  test.setTimeout(120_000);
  mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
  core = await startCore(
    join(root, "core"),
    "health-probe",
    join(root, "herdr-core", "default.sock"),
  );
  await seedSinglePaneSpace(core.socketPath);
  const state = join(root, "state");
  writeFileSync(join(state, "bots.sqlite"), "not-a-valid-sqlite-database-header", { mode: 0o600 });

  app = await launchDesktop(root, undefined, { launchTimeoutMs: 30_000 });
  const page = await app.firstWindow();
  await expect.poll(() => readServingHolder(state), { timeout: 30_000 }).toBeDefined();
  // Nothing opens by itself; only the Settings button carries the notice.
  const settings = page
    .getByLabel("Footer")
    .getByRole("link", { name: /^Settings.*this computer needs attention$/ });
  await expect(settings).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("alert")).toHaveCount(0);

  let path = "";
  await expect(async () => {
    const terminal = await findLocalTerminal(state);
    expect(terminal).toBeDefined();
    path = terminalPagePath(terminal!);
  }).toPass({ timeout: 20_000 });
  await page.evaluate((target) => {
    history.pushState(null, "", target);
    dispatchEvent(new PopStateEvent("popstate"));
  }, path);
  const terminal = page.getByRole("region", { name: "Terminal screen" });
  const screen = await captureScreen(page);
  await expect.poll(() => screen(), { timeout: 20_000 }).toContain("KEYS[]");
  await terminal.press("Enter");
  await page.keyboard.type("A");
  await expect.poll(() => screen()).toContain("KEYS[41]");
  expect((await core.probe()).keys).toBe("41");

  await settings.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await expect(
    dialog.getByRole("link", { name: "General, this computer needs attention" }),
  ).toBeVisible();
  const computer = dialog.getByRole("region", { name: "This computer" });
  await expect(computer).toContainText("Computer service is running");
  const bots = computer.getByRole("listitem", { name: "Bots" });
  await expect(bots).toBeVisible();
  // Settings and `sigo doctor` read the same diagnosis.
  const doctor = runSigoCapture(serviceEnv(), ["doctor", "--offline", "--json"]);
  const check = doctorReport
    .parse(JSON.parse(doctor.stdout))
    .checks.find(({ id }) => id === "bots_store");
  expect(check?.code).toBe("store_degraded");
  await expect(bots).toContainText(check!.code);
  // Doctor names the module in front of the message; Settings shows that name as the row's title.
  const prefix = "Module 'bots_store' is degraded: ";
  expect(check!.message).toContain(prefix);
  await expect(bots).toContainText(check!.message.replace(prefix, ""));
  await expect(bots).toContainText(check!.next!);
});
