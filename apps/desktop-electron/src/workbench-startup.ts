import { workbenchUrl } from "./main-constants.ts";

/** How long a window waits for the Host daemon before it shows This computer Settings. */
const STARTUP_GRACE_MS = 10_000;

const offlineSettingsUrl = new URL("/?settings=general", workbenchUrl).href;

export interface StartupDaemon {
  readonly serving: boolean;
  /** The person took this computer offline or removed Sigo, so waiting for the Host daemon is pointless. */
  readonly intentionallyOffline: boolean;
  /** Host daemon and Desktop speak incompatible protocols, and only the person can update one of them. */
  readonly needsUpdate: boolean;
  whenServing(signal: AbortSignal): Promise<void>;
  onChange(listener: () => void): () => void;
}

export interface WorkbenchStartup {
  readonly view: { loadURL(url: string): Promise<void>; reload(): void };
  readonly daemon: StartupDaemon;
  readonly targetUrl: string;
  /** Vite dev mode: open the page at once, whatever the Host daemon does. */
  readonly immediate: boolean;
  /** Aborts when the window closes. */
  readonly signal: AbortSignal;
}

/** Resolve once the Host daemon serves, an update is needed, or the grace period is over. */
async function startupGrace(daemon: StartupDaemon, signal: AbortSignal): Promise<void> {
  if (daemon.needsUpdate) return;
  const settled = new AbortController();
  const lifetime = AbortSignal.any([signal, settled.signal]);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopListening: (() => void) | undefined;
  const serving = daemon.whenServing(lifetime);
  // Settling below ends this wait too; its rejection is expected then.
  serving.catch(() => undefined);
  try {
    await Promise.race([
      serving,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, STARTUP_GRACE_MS);
        stopListening = daemon.onChange(() => {
          if (daemon.needsUpdate) resolve();
        });
      }),
    ]);
  } finally {
    clearTimeout(timer);
    stopListening?.();
    settled.abort();
  }
}

/**
 * Open the workbench without ever leaving the window blank (ADR-0068, ADR-0083). A first start may briefly wait
 * for an old Desktop or signature checks, so allow a short grace period before This computer Settings, which
 * explains the service state and offers recovery. The workbench loads once the Host daemon serves.
 */
export async function loadWorkbench(startup: WorkbenchStartup): Promise<void> {
  const { view, daemon, targetUrl, immediate, signal } = startup;
  if (!immediate && !daemon.serving) {
    if (!daemon.intentionallyOffline) await startupGrace(daemon, signal);
    if (!daemon.serving) {
      await view.loadURL(offlineSettingsUrl);
      await daemon.whenServing(signal);
      // Reloading keeps This computer Settings open on top of the now available workbench.
      if (!signal.aborted) view.reload();
      return;
    }
  }
  await view.loadURL(targetUrl);
}
