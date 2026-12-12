import type { MenuItemConstructorOptions } from "electron";
import { z } from "zod";

import { releaseUrlSchema, semverSchema } from "./update-manifest.ts";

/** Stable application menu item ID for the dynamic update action right below "About Sigo". */
export const DESKTOP_UPDATE_MENU_ITEM_ID = "desktop-update-action";

/** IPC channel names for Desktop update queries, mutations, and change notifications. */
export const updateChannels = {
  state: "desktop-updates-state",
  check: "desktop-updates-check",
  download: "desktop-updates-download",
  install: "desktop-updates-install",
  setAutoDownload: "desktop-updates-set-auto-download",
  dismissVersion: "desktop-updates-dismiss-version",
  openReleaseNotes: "desktop-updates-open-release-notes",
  openDownloadPage: "desktop-updates-open-download-page",
  resumeTab: "desktop-updates-resume-tab",
  resumeFrame: "desktop-updates-resume-frame",
  frameShown: "desktop-updates-frame-shown",
  takeCompletion: "desktop-updates-take-completion",
  openInstalledReleaseNotes: "desktop-updates-open-installed-release-notes",
  changed: "desktop-updates-changed",
} as const;

export const desktopUpdateStatusSchema = z.enum([
  "disabled",
  "idle",
  "checking",
  "up_to_date",
  "available_manual",
  "downloading",
  "downloaded",
  "installing",
  "error",
]);

export type DesktopUpdateStatus = z.infer<typeof desktopUpdateStatusSchema>;

export const desktopUpdateProgressSchema = z.strictObject({
  percent: z.number().min(0).max(100),
  transferredBytes: z.number().nonnegative(),
  totalBytes: z.number().nonnegative(),
});

export type DesktopUpdateProgress = z.infer<typeof desktopUpdateProgressSchema>;

export const desktopUpdateSnapshotSchema = z.strictObject({
  status: desktopUpdateStatusSchema,
  currentVersion: z.string().min(1),
  autoDownload: z.boolean(),
  required: z.boolean(),
  manualCheck: z.boolean().optional(),
  targetVersion: semverSchema.optional(),
  releaseNotesUrl: releaseUrlSchema.optional(),
  downloadUrl: releaseUrlSchema.optional(),
  canAutoUpdate: z.boolean(),
  progress: desktopUpdateProgressSchema.optional(),
  lastCheckedAt: z.number().int().nonnegative().optional(),
  dismissedVersion: semverSchema.optional(),
  errorMessage: z.string().min(1).optional(),
  installFailed: z.literal(true).optional(),
});

export type DesktopUpdateSnapshot = z.infer<typeof desktopUpdateSnapshotSchema>;

export interface UpdateMenuActions {
  check(): void;
  download(): void;
  install(): void;
  openDownloadPage(): void;
}

/** Builds the dynamic `Sigo` application menu item displayed directly below "About Sigo". */
export function buildUpdateMenuItem(
  snapshot: DesktopUpdateSnapshot,
  actions: UpdateMenuActions,
): MenuItemConstructorOptions {
  switch (snapshot.status) {
    case "disabled":
      return {
        id: DESKTOP_UPDATE_MENU_ITEM_ID,
        label: "Check for Updates...",
        enabled: false,
      };
    case "checking":
      return {
        id: DESKTOP_UPDATE_MENU_ITEM_ID,
        label: "Checking for Updates...",
        enabled: false,
      };
    case "available_manual":
      return {
        id: DESKTOP_UPDATE_MENU_ITEM_ID,
        label: snapshot.targetVersion
          ? `Download Update (v${snapshot.targetVersion})...`
          : "Download Update...",
        enabled: true,
        click: () => (snapshot.canAutoUpdate ? actions.download() : actions.openDownloadPage()),
      };
    case "downloading": {
      const percent = Math.round(snapshot.progress?.percent ?? 0);
      return {
        id: DESKTOP_UPDATE_MENU_ITEM_ID,
        label: `Downloading Update (${percent}%)...`,
        enabled: false,
      };
    }
    case "downloaded":
      return {
        id: DESKTOP_UPDATE_MENU_ITEM_ID,
        label: snapshot.targetVersion
          ? `Restart to Update (v${snapshot.targetVersion})...`
          : "Restart to Update...",
        enabled: true,
        click: () => actions.install(),
      };
    case "installing":
      return {
        id: DESKTOP_UPDATE_MENU_ITEM_ID,
        label: "Installing Update...",
        enabled: false,
      };
    case "idle":
    case "up_to_date":
    case "error":
      return {
        id: DESKTOP_UPDATE_MENU_ITEM_ID,
        label: "Check for Updates...",
        enabled: true,
        click: () => actions.check(),
      };
  }
}
