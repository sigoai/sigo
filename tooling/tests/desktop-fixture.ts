import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { _electron, expect, type ElectronApplication, type Page } from "@playwright/test";

import { followDesktopSignIn } from "../../apps/server/test/desktop.ts";
import type { fakeGitHub } from "../../apps/server/test/fake-github.ts";
import type { TestService } from "../../apps/server/test/service.ts";
import { waitForProcessesExit } from "./core-fixture.ts";
import { compiledSigo, runHostDaemon } from "./host-daemon-fixture.ts";
import { isProtoTestBackend } from "./proto-backend/switch.ts";

// Desktop app fixture: launches Electron with isolated HOME/XDG/state directories, stubs the system browser, and delivers sign-in deep links directly.

const desktop = fileURLToPath(new URL("../../apps/desktop-electron/", import.meta.url));
const requireFromDesktop = createRequire(join(desktop, "package.json"));

function electronExecutable(): string {
  const executable: unknown = requireFromDesktop("electron");
  if (typeof executable !== "string")
    throw new Error("Electron did not return its executable path.");
  return executable;
}

const trayProbe = fileURLToPath(new URL("./desktop-tray-probe.cjs", import.meta.url));
const installedDesktop = process.env.SIGO_TEST_DESKTOP_EXECUTABLE;
const installedRuntime = process.env.SIGO_TEST_DESKTOP_RUNTIME;
const intelUnderRosetta = process.env.SIGO_TEST_MAC_INTEL_ROSETTA === "1";

/** Offline account service and relay: point to closed ports and route Node fetch through an unreachable proxy so real network is never touched. */
const offline = {
  SIGO_RELAY_ORIGIN: "https://127.0.0.1:1",
  NODE_USE_ENV_PROXY: "1",
  HTTP_PROXY: "http://127.0.0.1:1",
  HTTPS_PROXY: "http://127.0.0.1:1",
};

export interface LaunchOptions {
  /** Extra arguments appended to the Electron launch command. */
  args?: readonly string[];
  /** Override or add isolated environment variables (e.g., core env with GIT_*). */
  env?: Record<string, string | undefined>;
  /** Override startup allowance for a test that provisions native services or a packaged runtime. */
  launchTimeoutMs?: number;
  /**
   * External daemon executable to launch alongside Electron (defaults to `SIGO_TEST_CLI` or
   * `target/release/sigo`). Set `manageDaemon: false` when a test manages daemon start/restart itself.
   */
  daemonExecutable?: string;
  manageDaemon?: boolean;
}

/**
 * Shared entrypoint for all desktop tests: launches Electron with isolated dirs under `root` containing Electron userData (`desktop`) and environment state (`state`),
 * with HOME and XDG dirs pointing to `root`. Connects to a local account service when `service` is provided; otherwise starts offline (relay and proxy point to closed ports).
 */
export async function launchDesktop(
  root: string,
  service?: URL,
  {
    args = [],
    env = {},
    launchTimeoutMs,
    daemonExecutable,
    manageDaemon = true,
  }: LaunchOptions = {},
) {
  const needsForegroundProto =
    !installedRuntime &&
    !installedDesktop &&
    manageDaemon &&
    env.SIGO_DESKTOP_DAEMON_MODE !== "external";
  const protoForegroundExecutable = needsForegroundProto
    ? (daemonExecutable ?? (isProtoTestBackend() ? compiledSigo() : undefined))
    : undefined;
  const isolated = Object.fromEntries(
    Object.entries({
      HOME: root,
      PATH: process.env.PATH ?? "",
      // Linux graphical session (xvfb-run in CI): isolated env omits DISPLAY so Electron fails to start (Missing X server or $DISPLAY).
      DISPLAY: process.env.DISPLAY,
      XAUTHORITY: process.env.XAUTHORITY,
      XDG_RUNTIME_DIR: root,
      XDG_CONFIG_HOME: root,
      XDG_STATE_HOME: root,
      XDG_DATA_HOME: root,
      XDG_CACHE_HOME: root,
      SIGO_STATE_DIR: join(root, "state"),
      ...(protoForegroundExecutable && { SIGO_HOST_DAEMON_BIN: protoForegroundExecutable }),
      ...(installedDesktop && {
        HC_SOCKET: join(root, "herdr-core", "default.sock"),
      }),
      ...(service ? { SIGO_SERVICE_ORIGIN: service.origin } : offline),
      ...env,
    }).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
  // The packaged UI uses its normal managed client path. Provision the actual bundled binary
  // outside Electron so CI never registers a service in the runner's login session.
  // In unpackaged Desktop runs, Electron itself supervises the Rust daemon via
  // `SIGO_HOST_DAEMON_BIN` (single-service probe, crash restart, and clean shutdown on quit).
  const daemon =
    installedRuntime &&
    runHostDaemon({ ...isolated, SIGO_DAEMON_MANAGED: "1" }, 20_000, false, installedRuntime);
  let app: ElectronApplication;
  try {
    if (daemon) await daemon.origin;
    app = await _electron.launch({
      executablePath: installedDesktop || electronExecutable(),
      // Use mock keychain: session encryption persists to disk without touching the OS keychain.
      // Load tray probe before the desktop entrypoint so it records the tray menu created at startup.
      args: [
        ...(installedDesktop ? [] : ["-r", trayProbe, desktop]),
        `--user-data-dir=${join(root, "desktop")}`,
        "--use-mock-keychain",
        // Select the keyring-free backend that the test preload enables for safeStorage.
        ...(process.platform === "linux" ? ["--password-store=basic"] : []),
        // Use the hosted Apple Silicon runner's virtual Metal GPU for the Intel DMG under Rosetta.
        ...(intelUnderRosetta
          ? [
              "--use-gl=angle",
              "--use-angle=metal",
              "--ignore-gpu-blocklist",
              "--enable-logging=stderr",
              "--disable-background-timer-throttling",
              "--disable-backgrounding-occluded-windows",
              "--disable-renderer-backgrounding",
            ]
          : []),
        ...(process.platform === "linux" ? ["--enable-unsafe-swiftshader"] : []),
        ...args,
      ],
      env: isolated,
      timeout: launchTimeoutMs ?? (intelUnderRosetta ? 90_000 : installedDesktop ? 30_000 : 10_000),
    });
  } catch (error: unknown) {
    if (daemon) await daemon.stop();
    throw error;
  }
  // Stub system browser: record sign-in URLs desktop tries to open without altering OS deep-link handlers.
  await app.evaluate(({ app: electronApp, dialog, shell }) => {
    const opened: string[] = [];
    Reflect.set(globalThis, "openedUrls", opened);
    shell.openExternal = (url) => {
      opened.push(url);
      return Promise.resolve();
    };
    electronApp.setAsDefaultProtocolClient = () => true;
    // Stub system login items: store launch-at-login in memory without modifying machine login items (unpackaged runs would register generic Electron.app).
    const loginItem = { openAtLogin: false };
    const settings = electronApp.getLoginItemSettings();
    electronApp.setLoginItemSettings = ({ openAtLogin }) => {
      if (openAtLogin !== undefined) loginItem.openAtLogin = openAtLogin;
    };
    electronApp.getLoginItemSettings = () => ({ ...settings, ...loginItem });
    // Stub confirmation dialog: skip native UI, record options, and answer per `quitDialogAnswer` (defaults to cancel; tests allow quit explicitly).
    const dialogs: unknown[] = [];
    Reflect.set(globalThis, "quitDialogs", dialogs);
    Reflect.set(dialog, "showMessageBox", (...call: unknown[]) => {
      dialogs.push(call.at(-1));
      const answer: unknown = Reflect.get(globalThis, "quitDialogAnswer");
      return Promise.resolve({ response: answer === "quit" ? 0 : 1, checkboxChecked: false });
    });
  });
  // Match playwright.config reducedMotion: Electron ignores the `use` option, so emulate reduced motion per window
  // to suppress CSS and motion animations so assertions do not wait on animations (ADR-0010).
  const reduceMotion = (window: Page) =>
    window.emulateMedia({ reducedMotion: "reduce" }).catch(() => undefined);
  app.on("window", (window) => void reduceMotion(window));
  await Promise.all(app.windows().map(reduceMotion));
  // Quitting while online requires confirmation (intercepted by before-quit), and Playwright's close() goes through app.quit():
  // allow the stub to choose "quit" before closing so the default cancel does not hang close().
  // close() resolves once the main process is gone, but child processes (the utility-process Host daemon writing into the state
  // directory) may still be exiting: wait for all of them so callers can remove the directory safely (SIGO-381).
  const close = app.close.bind(app);
  app.close = async () => {
    let pids: number[];
    try {
      await answerQuitDialog(app, "quit");
      pids = await app.evaluate(({ app: electronApp }) =>
        electronApp.getAppMetrics().map(({ pid }) => pid),
      );
    } finally {
      // Attempt to close even when the process list cannot be captured. Let that failure block state deletion.
      try {
        await close();
      } finally {
        if (daemon) await daemon.stop();
      }
    }
    await waitForProcessesExit(pids, "desktop process");
  };
  return app;
}

export async function showAllDesktopComputers(window: Page): Promise<void> {
  await window.getByRole("button", { name: "Filter by computer" }).click();
  await window.getByRole("menuitemradio", { name: "All computers" }).click();
}

/** Click Sign in in the Account region, complete browser authorization via stub, and deliver the deep link back to desktop. */
export async function signInDesktop(
  app: ElectronApplication,
  window: Page,
  service: TestService,
  github: ReturnType<typeof fakeGitHub>,
  activation: "pointer" | "keyboard" = "pointer",
) {
  // Account section lives in Settings -> Account and devices.
  let account = window.getByRole("region", { name: "Account" });
  if ((await account.count()) === 0) {
    await window.goto(new URL("/?settings=account", window.url()).href);
    account = window.getByRole("region", { name: "Account" });
  }
  const signIn = account.getByRole("button", { name: "Sign in" });
  if (activation === "keyboard") await signIn.press("Enter");
  else await signIn.click();
  await expect(account).toContainText("Finish signing in in your browser");
  const opened = await app.evaluate(() => Reflect.get(globalThis, "openedUrls") as string[]);
  const signInUrl = opened.at(-1);
  expect(signInUrl).toBeDefined();
  const { deepLink } = await followDesktopSignIn(service, github, signInUrl!);
  await app.evaluate(({ app: electronApp }, link) => {
    electronApp.emit("open-url", { preventDefault() {} }, link);
  }, deepLink);
}

/** Tray menu item labels (first line is status); empty if the tray is not created yet. */
export function trayLabels(app: ElectronApplication) {
  return app.evaluate(() => {
    const menu: unknown = Reflect.get(globalThis, "sigoTrayMenu");
    if (!(menu instanceof Object) || !("items" in menu) || !Array.isArray(menu.items)) return [];
    return menu.items.map((item: { label: string; type: string }) =>
      item.type === "separator" ? "---" : item.label,
    );
  });
}

/** Tray status line. */
export async function trayStatus(app: ElectronApplication) {
  return (await trayLabels(app))[0];
}

/** Click a tray menu item (simulating a user click in the tray). */
export function clickTray(app: ElectronApplication, label: string) {
  return app.evaluate((_electron, wanted) => {
    const menu = Reflect.get(globalThis, "sigoTrayMenu") as Electron.Menu;
    const item = menu.items.find((candidate) => candidate.label === wanted);
    if (!item) throw new Error(`Tray item not found: "${wanted}".`);
    item.click();
  }, label);
}

/** Next answer for the quit confirmation dialog: `quit` clicks Quit, `cancel` clicks Cancel. */
export function answerQuitDialog(app: ElectronApplication, answer: "quit" | "cancel") {
  return app.evaluate((_electron, value) => {
    Reflect.set(globalThis, "quitDialogAnswer", value);
  }, answer);
}

/** Quit confirmation dialogs shown (`showMessageBox` options). */
export function quitDialogs(app: ElectronApplication) {
  return app.evaluate(
    () => Reflect.get(globalThis, "quitDialogs") as { message: string; detail?: string }[],
  );
}
