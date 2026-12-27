import { SigoUpdater } from "sigo-native";

import { toastFailure } from "../ui/index.ts";
import type { UpdateAction } from "./update-words.ts";

const ACTIONS: Readonly<Record<UpdateAction, () => void | Promise<void>>> = {
  check: () => SigoUpdater.checkForUpdates(),
  update: () => SigoUpdater.updateNow(),
  restart: () => SigoUpdater.installAndRestart(),
  openPage: () => SigoUpdater.openDownloadPage(),
};

const FAILURES: Readonly<Record<UpdateAction, string>> = {
  check: "Could not check for updates. Try again.",
  update: "Could not download the update. Try again.",
  restart: "Could not install the update. This version keeps running.",
  openPage: "Could not open the download page. Try again.",
};

/** Does `action`. What it leads to shows in the updater snapshot; what could not start, here. */
export async function runUpdateAction(action: UpdateAction): Promise<void> {
  try {
    await ACTIONS[action]();
  } catch {
    toastFailure(FAILURES[action])();
  }
}

export function openReleaseNotes(): void {
  try {
    SigoUpdater.openReleaseNotes();
  } catch {
    toastFailure("Could not open the release notes. Try again.")();
  }
}

export function setDownloadsByItself(enabled: boolean): void {
  try {
    SigoUpdater.setAutoCheckPreference(enabled);
  } catch {
    toastFailure("Could not save this setting. Try again.")();
  }
}

/** Remembers that the user was told. Where that fails, a later launch says it again. */
export function remember(told: "updated" | "version"): void {
  try {
    if (told === "updated") SigoUpdater.clearJustUpdated();
    else SigoUpdater.markAnnounced();
  } catch {
    // Being told twice is all that comes of it.
  }
}
