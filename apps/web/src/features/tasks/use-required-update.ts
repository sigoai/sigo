import type { DesktopBridgeUpdate } from "@sigo/desktop-bridge";

import { reloadPage } from "../account/page-location.ts";
import { useDesktopHost, useDesktopUpdate } from "../desktop-host/use-desktop-host.ts";

/** The way out for a client that is too old to sync (ADR-0090). */
export interface RequiredUpdate {
  /** How far the update is, once it has begun. */
  readonly progress?: string;
  /** Absent while there is nothing to press. */
  readonly action?: { readonly label: string; readonly run: () => void };
}

/** What the updater of Desktop is doing, and the word on the button for its next step. */
function desktopUpdateWords(update: DesktopBridgeUpdate): {
  readonly progress?: string;
  readonly label?: string;
} {
  switch (update.phase) {
    case "idle":
      return { label: "Update" };
    case "checking":
      return { progress: "Checking for updates\u2026" };
    case "downloading":
      return { progress: `Downloading Sigo ${update.version}, ${String(update.percent)}%` };
    case "preparing":
      return { progress: `Preparing Sigo ${update.version}\u2026` };
    case "ready":
      return { progress: `Sigo ${update.version} is ready`, label: "Restart" };
    case "restarting":
      return { progress: "Restarting\u2026" };
    case "failed":
      return { progress: "The update did not work", label: "Try again" };
    case "up-to-date":
      return { progress: "No newer version is out yet", label: "Check again" };
    case "off":
      return { progress: "Updates are turned off on this computer" };
  }
}

/** A browser gets the new version by loading the page again; Desktop has its own updater. */
export function useRequiredUpdate(): RequiredUpdate {
  const desktopHost = useDesktopHost();
  const update = useDesktopUpdate(desktopHost);
  if (!desktopHost || !update) return { action: { label: "Reload", run: reloadPage } };
  const { progress, label } = desktopUpdateWords(update);
  return {
    ...(progress !== undefined && { progress }),
    ...(label !== undefined && { action: { label, run: () => desktopHost.update.request() } }),
  };
}
