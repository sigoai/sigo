import { EventEmitter } from "node:events";

import type { BrowserWindow } from "electron";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const appEmitter = new EventEmitter();
const powerEmitter = new EventEmitter();

const quitMock = vi.fn();
const getAllWindowsMock = vi.fn<() => BrowserWindow[]>();
const releaseSingleInstanceLockMock = vi.fn();
const requestSingleInstanceLockMock = vi.fn(() => true);
const showMessageBoxMock = vi.fn(async (..._args: unknown[]) => ({
  response: 0,
  checkboxChecked: false,
}));

vi.mock("electron", () => ({
  app: {
    on: (event: string, listener: (...args: unknown[]) => void) => appEmitter.on(event, listener),
    off: (event: string, listener: (...args: unknown[]) => void) => appEmitter.off(event, listener),
    quit: (...args: unknown[]) => quitMock(...args),
    releaseSingleInstanceLock: () => releaseSingleInstanceLockMock(),
    requestSingleInstanceLock: () => requestSingleInstanceLockMock(),
  },
  BrowserWindow: { getAllWindows: () => getAllWindowsMock() },
  dialog: {
    showMessageBox: (...args: unknown[]) => showMessageBoxMock(...args),
  },
  powerMonitor: {
    on: (event: string, listener: (...args: unknown[]) => void) => powerEmitter.on(event, listener),
    off: (event: string, listener: (...args: unknown[]) => void) =>
      powerEmitter.off(event, listener),
  },
}));

import { QuitGuard } from "../src/quit-guard.ts";

function nativeWindow(visible: boolean, order: string[] = []) {
  const window = {
    isVisible: vi.fn(() => visible),
    isDestroyed: vi.fn(() => false),
    hide: vi.fn(() => order.push("hide-window")),
    show: vi.fn(() => order.push("show-window")),
  };
  getAllWindowsMock.mockReturnValue([...getAllWindowsMock(), window as unknown as BrowserWindow]);
  return window;
}

function emitBeforeQuit(): { defaultPrevented: boolean } {
  const event = {
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
  };
  appEmitter.emit("before-quit", event);
  return event;
}

describe("QuitGuard", () => {
  let guard: QuitGuard | undefined;

  beforeEach(() => {
    appEmitter.removeAllListeners();
    powerEmitter.removeAllListeners();
    quitMock.mockReset();
    getAllWindowsMock.mockReset().mockReturnValue([]);
    releaseSingleInstanceLockMock.mockReset();
    requestSingleInstanceLockMock.mockReset().mockReturnValue(true);
    showMessageBoxMock.mockReset().mockResolvedValue({ response: 0, checkboxChecked: false });
  });

  afterEach(() => {
    guard?.dispose();
    guard = undefined;
  });

  test("quitForUpdate hides all visible windows before stopping Host daemon or starting the installer", async () => {
    const order: string[] = [];
    const firstWindow = nativeWindow(true, order);
    const secondWindow = nativeWindow(true, order);
    const hiddenWindow = nativeWindow(false, order);
    let finishStop!: () => void;
    const stopDone = new Promise<void>((resolve) => {
      finishStop = resolve;
    });

    guard = new QuitGuard({
      needsConfirmation: () => true,
      beforeExit: async () => {
        order.push("host-daemon-stop-start");
        await stopDone;
        order.push("host-daemon-stop-end");
      },
      beforeNormalQuit: () => {
        order.push("before-normal-quit");
        return true;
      },
    });

    releaseSingleInstanceLockMock.mockImplementation(() => {
      order.push("release-lock");
    });

    const install = vi.fn(() => {
      order.push("quit-and-install");
      // Emulate electron-updater emitting before-quit during quitAndInstall.
      const followUp = emitBeforeQuit();
      expect(followUp.defaultPrevented).toBe(false);
    });

    const first = guard.quitForUpdate(install);
    // Coalesce concurrent update-restart requests.
    const duplicate = guard.quitForUpdate(install);

    expect(showMessageBoxMock).not.toHaveBeenCalled();
    expect(releaseSingleInstanceLockMock).not.toHaveBeenCalled();
    expect(install).not.toHaveBeenCalled();
    expect(firstWindow.hide).toHaveBeenCalledTimes(1);
    expect(secondWindow.hide).toHaveBeenCalledTimes(1);
    expect(hiddenWindow.hide).not.toHaveBeenCalled();

    finishStop();
    const [firstStarted, duplicateStarted] = await Promise.all([first, duplicate]);

    expect(firstStarted).toBe(true);
    expect(duplicateStarted).toBe(false);
    expect(showMessageBoxMock).not.toHaveBeenCalled();
    expect(install).toHaveBeenCalledTimes(1);
    expect(quitMock).not.toHaveBeenCalled();
    expect(firstWindow.show).not.toHaveBeenCalled();
    expect(secondWindow.show).not.toHaveBeenCalled();
    expect(order).toEqual([
      "hide-window",
      "hide-window",
      "host-daemon-stop-start",
      "host-daemon-stop-end",
      "release-lock",
      "quit-and-install",
    ]);
  });

  test("quitForUpdate returns false when a normal quit confirmation dialog is already open and succeeds after user cancels", async () => {
    let finishDialog!: (response: { response: number; checkboxChecked: boolean }) => void;
    showMessageBoxMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishDialog = resolve;
        }),
    );

    guard = new QuitGuard({
      needsConfirmation: () => true,
      beforeExit: async () => undefined,
    });

    emitBeforeQuit();
    await vi.waitFor(() => expect(showMessageBoxMock).toHaveBeenCalledTimes(1));

    const install = vi.fn();
    await expect(guard.quitForUpdate(install)).resolves.toBe(false);
    expect(install).not.toHaveBeenCalled();

    // User cancels the confirmation dialog; subsequent quitForUpdate proceeds cleanly.
    finishDialog({ response: 1, checkboxChecked: false });
    await vi.waitFor(async () => {
      expect(await guard!.quitForUpdate(install)).toBe(true);
    });
    expect(install).toHaveBeenCalledTimes(1);
  });

  test("quitForUpdate restores the previously visible windows and re-acquires the lock if install fails", async () => {
    const visibleWindow = nativeWindow(true);
    const closedWindow = nativeWindow(true);
    const alreadyHidden = nativeWindow(false);
    guard = new QuitGuard({
      needsConfirmation: () => true,
      beforeExit: async () => undefined,
    });

    await expect(
      guard.quitForUpdate(async () => {
        await Promise.resolve();
        closedWindow.isDestroyed.mockReturnValue(true);
        expect(visibleWindow.show).not.toHaveBeenCalled();
        throw new Error("installer failed");
      }),
    ).rejects.toThrow("installer failed");

    expect(releaseSingleInstanceLockMock).toHaveBeenCalledTimes(1);
    expect(requestSingleInstanceLockMock).toHaveBeenCalledTimes(1);
    expect(visibleWindow.show).toHaveBeenCalledTimes(1);
    expect(closedWindow.show).not.toHaveBeenCalled();
    expect(alreadyHidden.show).not.toHaveBeenCalled();

    // Subsequent before-quit must still be intercepted by the guard (not left stuck in #ready).
    showMessageBoxMock.mockResolvedValueOnce({ response: 1, checkboxChecked: false });
    const event = emitBeforeQuit();
    expect(event.defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(showMessageBoxMock).toHaveBeenCalledTimes(1));
    expect(quitMock).not.toHaveBeenCalled();
  });

  test("a failed update brings the Host daemon back after it was stopped", async () => {
    const order: string[] = [];
    guard = new QuitGuard({
      needsConfirmation: () => true,
      beforeExit: async () => {
        order.push("stop");
      },
      onUpdateFailed: () => order.push("launch"),
    });
    await expect(
      guard.quitForUpdate(() => {
        order.push("install");
        throw new Error("installer failed");
      }),
    ).rejects.toThrow("installer failed");
    expect(order).toEqual(["stop", "install", "launch"]);
    expect(await guard.quitForUpdate(() => undefined)).toBe(true);
    expect(order).toEqual(["stop", "install", "launch", "stop"]);
  });

  test("normal quit runs confirmation and beforeExit, then delegates to beforeNormalQuit silent install without plain app.quit when handled", async () => {
    const order: string[] = [];
    const beforeNormalQuit = vi.fn(() => {
      order.push("silent-install");
      return true;
    });

    guard = new QuitGuard({
      needsConfirmation: () => true,
      beforeExit: async () => {
        order.push("host-daemon-stop");
      },
      beforeNormalQuit,
    });

    showMessageBoxMock.mockImplementationOnce(async () => {
      order.push("confirm-dialog");
      return { response: 0, checkboxChecked: false };
    });

    const event = emitBeforeQuit();
    expect(event.defaultPrevented).toBe(true);

    await vi.waitFor(() => expect(beforeNormalQuit).toHaveBeenCalledTimes(1));
    expect(order).toEqual(["confirm-dialog", "host-daemon-stop", "silent-install"]);
    expect(quitMock).not.toHaveBeenCalled();
  });

  test("normal quit falls back to app.quit when beforeNormalQuit returns false, rejects asynchronously, or user has no pending update", async () => {
    const beforeNormalQuit = vi.fn(() => false);
    guard = new QuitGuard({
      needsConfirmation: () => false,
      beforeExit: async () => undefined,
      beforeNormalQuit,
    });

    emitBeforeQuit();
    await vi.waitFor(() => expect(quitMock).toHaveBeenCalledTimes(1));
    expect(beforeNormalQuit).toHaveBeenCalledTimes(1);
    expect(showMessageBoxMock).not.toHaveBeenCalled();

    // Async rejection from silent update install (e.g. Squirrel.Mac signature error) must never trap quit.
    guard.dispose();
    quitMock.mockReset();
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const failingNormalQuit = vi.fn(async () => {
        throw new Error("Squirrel.Mac signature verification failed");
      });
      guard = new QuitGuard({
        needsConfirmation: () => false,
        beforeExit: async () => undefined,
        beforeNormalQuit: failingNormalQuit,
      });

      emitBeforeQuit();
      await vi.waitFor(() => expect(quitMock).toHaveBeenCalledTimes(1));
      expect(failingNormalQuit).toHaveBeenCalledTimes(1);
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  test("OS shutdown (powerMonitor shutdown) skips confirmation and skips silent update install", async () => {
    const beforeNormalQuit = vi.fn(() => true);
    const beforeExit = vi.fn(async () => undefined);
    guard = new QuitGuard({
      needsConfirmation: () => true,
      beforeExit,
      beforeNormalQuit,
    });

    powerEmitter.emit("shutdown");
    emitBeforeQuit();

    await vi.waitFor(() => expect(quitMock).toHaveBeenCalledTimes(1));
    expect(showMessageBoxMock).not.toHaveBeenCalled();
    expect(beforeExit).toHaveBeenCalledTimes(1);
    expect(beforeNormalQuit).not.toHaveBeenCalled();
  });

  test("Windows session-end skips confirmation and skips silent update install", async () => {
    const beforeNormalQuit = vi.fn(() => true);
    const beforeExit = vi.fn(async () => undefined);
    guard = new QuitGuard({
      needsConfirmation: () => true,
      beforeExit,
      beforeNormalQuit,
    });

    const fakeWindow = new EventEmitter();
    guard.watch(fakeWindow as unknown as BrowserWindow);
    fakeWindow.emit("session-end");
    emitBeforeQuit();

    await vi.waitFor(() => expect(quitMock).toHaveBeenCalledTimes(1));
    expect(showMessageBoxMock).not.toHaveBeenCalled();
    expect(beforeExit).toHaveBeenCalledTimes(1);
    expect(beforeNormalQuit).not.toHaveBeenCalled();
  });
});
