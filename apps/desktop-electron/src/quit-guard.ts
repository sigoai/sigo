import { app, BrowserWindow, dialog, powerMonitor } from "electron";

// Unified quit gate for the app: tray "Quit Sigo", macOS app menu, Dock Quit, and Cmd+Q all go
// through before-quit. Prompt for confirmation when online (quitting stops Host daemon so phones
// cannot reach this computer), then stop Host daemon before allowing quit. Skip confirmation on OS
// shutdown, restart, or logout so we do not block the system; only stop Host daemon.
// Explicit update restarts (`quitForUpdate`) skip confirmation, hide windows, wait for Host daemon to stop,
// release the single-instance lock, and hand off to the updater's `quitAndInstall`.

/** Confirm before quitting while online. Returns whether to proceed. */
async function confirmQuit(): Promise<boolean> {
  const { response } = await dialog.showMessageBox({
    type: "warning",
    message: "Quit Sigo?",
    detail: "Your phone will not be able to connect to this computer after quitting.",
    buttons: ["Quit", "Cancel"],
    defaultId: 0,
    cancelId: 1,
  });
  return response === 0;
}

export interface QuitGuardOptions {
  /** Whether quitting right now needs confirmation (while Host daemon is online). */
  needsConfirmation(): boolean;
  /** Cleanup before allowing quit: gracefully stop Host daemon. */
  beforeExit(): Promise<void>;
  /**
   * Optional hook invoked during a normal (non-system-ending) quit after `beforeExit` finishes.
   * Return `true` when the hook takes over quitting (for example, silent update install on exit).
   */
  beforeNormalQuit?(): boolean | Promise<boolean>;
  /** An update could not be installed, so the app keeps running: undo `beforeExit`. */
  onUpdateFailed?(): void;
}

export class QuitGuard {
  readonly #options: QuitGuardOptions;
  readonly #onBeforeQuit: (event: Electron.Event) => void;
  readonly #onShutdown: () => void;
  /** Cleanup completed; let the next before-quit proceed. */
  #ready = false;
  /** Prompt open or cleanup running: coalesce duplicate quit requests without stacking dialogs. */
  #pending = false;
  /** OS is shutting down, restarting, or logging out. */
  #systemEnding = false;
  #restartingForUpdate = false;

  get restartingForUpdate(): boolean {
    return this.#restartingForUpdate;
  }

  constructor(options: QuitGuardOptions) {
    this.#options = options;
    this.#onBeforeQuit = (event) => {
      if (this.#ready) return;
      event.preventDefault();
      void this.#quit();
    };
    // macOS shutdown maps to NSWorkspaceWillPowerOff (including logout); Linux maps to logind shutdown notification.
    this.#onShutdown = () => {
      this.#systemEnding = true;
    };
    app.on("before-quit", this.#onBeforeQuit);
    powerMonitor.on("shutdown", this.#onShutdown);
  }

  /** Windows notifies shutdown/restart/logout via window session-end; register every new window. */
  watch(window: BrowserWindow): void {
    window.on("session-end", () => {
      this.#systemEnding = true;
    });
  }

  /** Removes main-process listeners registered by this guard. */
  dispose(): void {
    app.off("before-quit", this.#onBeforeQuit);
    powerMonitor.off("shutdown", this.#onShutdown);
  }

  /**
   * Controlled update installation skips confirmation, hides visible windows, awaits `beforeExit()`,
   * releases the single-instance lock, and invokes `install()`.
   * Returns `false` during shutdown or an existing quit flow.
   */
  async quitForUpdate(install: () => void | Promise<void>): Promise<boolean> {
    if (this.#pending || this.#ready || this.#systemEnding) return false;
    this.#pending = true;
    this.#restartingForUpdate = true;
    const visibleWindows = BrowserWindow.getAllWindows().filter((window) => window.isVisible());
    let lockReleased = false;
    try {
      for (const window of visibleWindows) window.hide();
      await this.#options.beforeExit().catch((error: unknown) => console.error(error));
      this.#ready = true;
      app.releaseSingleInstanceLock();
      lockReleased = true;
      await install();
      return true;
    } catch (error: unknown) {
      this.#ready = false;
      this.#restartingForUpdate = false;
      if (lockReleased) {
        app.requestSingleInstanceLock();
      }
      for (const window of visibleWindows) {
        if (!window.isDestroyed()) window.show();
      }
      this.#options.onUpdateFailed?.();
      throw error;
    } finally {
      this.#pending = false;
    }
  }

  async #quit() {
    if (this.#pending) return;
    this.#pending = true;
    try {
      if (!this.#systemEnding && this.#options.needsConfirmation() && !(await confirmQuit()))
        return;
      // Still quit if cleanup fails: HostDaemonManager already force-kills Host daemon after its timeout.
      await this.#options.beforeExit().catch((error: unknown) => console.error(error));
      this.#ready = true;
      if (!this.#systemEnding && this.#options.beforeNormalQuit) {
        const handled = await Promise.resolve(this.#options.beforeNormalQuit()).catch(
          (error: unknown) => {
            console.error(error);
            return false;
          },
        );
        if (handled) return;
      }
      app.quit();
    } finally {
      this.#pending = false;
    }
  }
}
