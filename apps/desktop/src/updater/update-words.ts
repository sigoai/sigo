import type { UpdaterSnapshot } from "sigo-native";

/** What a press does about the update. */
export type UpdateAction = "check" | "update" | "restart" | "restartNow" | "openPage";

export interface UpdateStatus {
  readonly title: string;
  readonly description?: string;
  /** Quiet text before the button, so that a row does not change its height. */
  readonly value?: string;
  readonly failed?: boolean;
  /** The newer version has notes to read. */
  readonly notes?: boolean;
  /** Absent while Sigo works on it by itself. */
  readonly action?: { readonly label: string; readonly run: UpdateAction; readonly main?: boolean };
}

const RESTART = { label: "Restart", run: "restart", main: true } as const;
const INSTALL_ANYWAY = { label: "Install anyway", run: "restartNow" } as const;
const FAILURES = {
  check: {
    description: "Could not check for updates. Check your connection.",
    run: "check",
  },
  download: {
    description: "Could not download the update. Check your connection.",
    run: "update",
  },
  install: {
    description: "Could not install the update. This version keeps running.",
    run: "update",
  },
} as const;

/** Whether a ready version waits for changes to sync (ADR-0090). */
function isHeld({ unsyncedChanges, syncStopped }: UpdaterSnapshot): boolean {
  return unsyncedChanges > 0 && !syncStopped;
}

/** What happens to the changes that are not synced, or undefined when all are. */
export function unsyncedDetail(snapshot: UpdaterSnapshot): string | undefined {
  const { unsyncedChanges: count } = snapshot;
  if (count === 0) return undefined;
  if (isHeld(snapshot)) {
    return count === 1
      ? "Waits until 1 change is synced"
      : `Waits until ${count} changes are synced`;
  }
  return count === 1
    ? "1 change did not sync. You can copy it after the update"
    : `${count} changes did not sync. You can copy them after the update`;
}

/** The row in Settings (`DeskSettingsGeneral.dc.html`): where this copy stands, and one action. */
export function updateStatus(snapshot: UpdaterSnapshot): UpdateStatus {
  const { state, currentVersion, requiredVersion } = snapshot;
  const title = `Sigo ${currentVersion}`;
  if (snapshot.disabled) return { title, value: "Updates are off" };
  switch (state.kind) {
    case "checking":
      return { title, value: "Checking for updates…" };
    case "downloading":
      return { title, value: `Downloading ${state.version}, ${state.percent}%` };
    case "preparing":
      return { title, value: `Preparing ${state.version}…` };
    case "restarting":
      return { title, value: "Restarting…" };
    case "ready":
      return {
        title: `Sigo ${state.version} is ready`,
        description: unsyncedDetail(snapshot) ?? "Your terminals keep running",
        notes: true,
        action: isHeld(snapshot) ? INSTALL_ANYWAY : RESTART,
      };
    case "available":
      return {
        title: `Sigo ${state.version} is available`,
        description: `You have ${currentVersion}`,
        notes: true,
        action: { label: "Download", run: state.selfInstall ? "update" : "openPage", main: true },
      };
    case "failed": {
      const { description, run } = FAILURES[state.step];
      return { title, description, failed: true, action: { label: "Try again", run } };
    }
    case "upToDate":
      if (requiredVersion) {
        return {
          title: `Sigo ${requiredVersion} or later is required`,
          description: `You have ${currentVersion}`,
          action: { label: "Download", run: "openPage", main: true },
        };
      }
      return {
        title,
        ...(state.confirmed && { value: "Up to date" }),
        action: { label: "Check for updates", run: "check" },
      };
  }
}

export interface StandingNotice {
  readonly text: string;
  readonly detail: string;
  readonly busy: boolean;
  readonly action?: { readonly label: string; readonly run: UpdateAction };
}

/**
 * The notice that stays: while a restart that was asked for waits for changes to sync, and while this
 * version may not go on. Null otherwise.
 */
export function standingNotice(snapshot: UpdaterSnapshot): StandingNotice | null {
  const { state, requiredVersion, unsyncedChanges } = snapshot;
  if (snapshot.restartWaits) {
    return {
      text:
        unsyncedChanges === 1
          ? "Sigo restarts when 1 change is synced"
          : `Sigo restarts when ${unsyncedChanges} changes are synced`,
      detail: `Otherwise you may have to make ${unsyncedChanges === 1 ? "it" : "them"} again`,
      busy: false,
      action: INSTALL_ANYWAY,
    };
  }
  if (!requiredVersion) return null;
  const text = "This version of Sigo is too old";
  switch (state.kind) {
    case "checking":
    case "downloading":
    case "preparing":
    case "restarting":
      return { text: "Updating Sigo", detail: "Your agents keep running", busy: true };
    case "ready":
      return {
        text: `Sigo ${state.version} is ready`,
        detail: "This version is too old. Your agents keep running",
        busy: false,
        action: RESTART,
      };
    case "available":
    case "failed":
      return {
        text,
        detail: "Your agents keep running",
        busy: false,
        action: {
          label: "Update",
          run: state.kind === "available" && !state.selfInstall ? "openPage" : "update",
        },
      };
    case "upToDate":
      return {
        text,
        detail: `Get Sigo ${requiredVersion} or later`,
        busy: false,
        action: { label: "Download", run: "openPage" },
      };
  }
}

/** What the foot of the sidebar shows of the next version (decision 0260). */
export type FootUpdate =
  | { readonly kind: "progress"; readonly percent: number; readonly label: string }
  | { readonly kind: "offer"; readonly run: UpdateAction; readonly label: string }
  | { readonly kind: "ready"; readonly label: string; readonly detail: string };

/**
 * The place at the foot of the sidebar (`DeskShell.dc.html`). Null while there is nothing to do or
 * to follow, and while the notice that stays has the action.
 */
export function footUpdate(snapshot: UpdaterSnapshot): FootUpdate | null {
  const { state } = snapshot;
  if (snapshot.disabled || standingNotice(snapshot)) return null;
  switch (state.kind) {
    case "downloading":
      return {
        kind: "progress",
        percent: state.percent,
        label: `Downloading Sigo ${state.version}, ${state.percent}%`,
      };
    case "preparing":
      return { kind: "progress", percent: 100, label: `Preparing Sigo ${state.version}` };
    case "available":
      return {
        kind: "offer",
        run: state.selfInstall ? "update" : "openPage",
        label: `Download Sigo ${state.version}`,
      };
    case "ready":
      return {
        kind: "ready",
        label: `Restart to update to Sigo ${state.version}`,
        detail: unsyncedDetail(snapshot) ?? "Your agents keep running",
      };
    case "failed":
      // Sigo repeats a check, and a download that it may start by itself.
      if (state.step === "check" || (state.step === "download" && snapshot.autoCheck)) return null;
      return {
        kind: "offer",
        run: "update",
        label: `Could not ${state.step} the update. Try again`,
      };
    case "upToDate":
    case "checking":
    case "restarting":
      return null;
  }
}
