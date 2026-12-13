import type { DesktopUpdateSnapshot } from "./update-ipc.ts";
import type { NativeUpdaterAdapter } from "./updater-adapter.ts";
import {
  cloneSnapshot,
  stripTransientFields,
  type DownloadedDesktopUpdate,
} from "./updates-support.ts";

const GENERIC_INSTALL_ERROR = "Could not install the update. Please try again.";

export interface InstallHost {
  readonly adapter: NativeUpdaterAdapter | undefined;
  downloaded(): DownloadedDesktopUpdate | undefined;
  snapshot(): DesktopUpdateSnapshot;
  setSnapshot(snapshot: DesktopUpdateSnapshot): void;
  withPreferences(
    snapshot: Omit<DesktopUpdateSnapshot, "autoDownload" | "dismissedVersion">,
  ): DesktopUpdateSnapshot;
  onError(message: string, cause?: unknown): void;
  preparingInstall(): boolean;
  setPreparingInstall(value: boolean): void;
  quitForUpdate: ((install: () => void | Promise<void>) => Promise<boolean>) | undefined;
  prepareInstall:
    | ((update: DownloadedDesktopUpdate, relaunch: boolean) => Promise<() => void>)
    | undefined;
}

/** Installs a downloaded update through the quit guard, restoring the downloaded state on abort or failure. */
export async function installDownloadedUpdate(
  host: InstallHost,
  isSilent: boolean,
  relaunch: boolean,
  eligible: () => boolean,
): Promise<void> {
  const update = host.downloaded();
  if (!update || !host.quitForUpdate || !host.adapter || host.preparingInstall() || !eligible())
    return;
  const previous = cloneSnapshot(host.snapshot());
  const cleanPrevious = stripTransientFields(previous);
  const adapter = host.adapter;
  host.setPreparingInstall(true);
  let started = false;
  let discard: (() => void) | undefined;
  try {
    discard = await host.prepareInstall?.(update, relaunch);
    if (!eligible() || host.downloaded()?.version !== update.version) return;
    host.setSnapshot({ ...cleanPrevious, status: "installing" });
    started = await host.quitForUpdate(() =>
      adapter.quitAndInstall({ isSilent, isForceRunAfter: relaunch }),
    );
    if (!started) {
      // Another quit/confirmation flow is already pending; immediately restore downloaded state.
      host.setSnapshot(host.withPreferences({ ...cleanPrevious, status: "downloaded" }));
    }
  } catch (error: unknown) {
    host.onError("Desktop update install failed.", error);
    host.setSnapshot(
      host.withPreferences({
        ...cleanPrevious,
        status: "downloaded",
        errorMessage: GENERIC_INSTALL_ERROR,
        installFailed: true,
      }),
    );
  } finally {
    host.setPreparingInstall(false);
    if (!started) discard?.();
  }
}

/** Applies a downloaded update during a normal quit without relaunching; false falls back to a plain quit. */
export async function applyDownloadedUpdateOnQuit(host: InstallHost): Promise<boolean> {
  const update = host.downloaded();
  if (!update || !host.adapter || host.preparingInstall()) return false;
  let discard: (() => void) | undefined;
  try {
    discard = await host.prepareInstall?.(update, false);
    if (host.downloaded()?.version !== update.version) {
      discard?.();
      return false;
    }
    await host.adapter.quitAndInstall({ isSilent: true, isForceRunAfter: false });
    return true;
  } catch (error: unknown) {
    discard?.();
    host.onError("Desktop silent update on quit failed.", error);
    return false;
  }
}
