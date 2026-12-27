import type { UpdaterSnapshot } from "sigo-native";

/** What a press does about the update. */
export type UpdateAction = "check" | "update" | "restart" | "openPage";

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
        description: "Your terminals keep running",
        notes: true,
        action: RESTART,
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

export interface RequiredNotice {
  readonly text: string;
  readonly detail: string;
  readonly busy: boolean;
  readonly action?: { readonly label: string; readonly run: UpdateAction };
}

/** The notice that stays while this version may not go on. Null when it may. */
export function requiredNotice(snapshot: UpdaterSnapshot): RequiredNotice | null {
  const { state, requiredVersion } = snapshot;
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
