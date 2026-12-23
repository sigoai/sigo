import type { ComputerSnapshot, LoginItemIssue, UpdaterSnapshot } from "sigo-native";

export function hasComputerNotice(snap: ComputerSnapshot | undefined): boolean {
  return Boolean(
    snap &&
    (snap.degradedCount > 0 ||
      snap.startupFailureCode ||
      snap.actionError ||
      ["attention", "startFailed", "updateDesktop", "updateComputer"].includes(snap.servicePhase)),
  );
}

export type ServiceAction =
  | "goOffline"
  | "goOnline"
  | "retry"
  | "updateComputer"
  | "updateDesktop"
  | "restartDesktop";

export interface ServiceProblem {
  readonly title: string;
  readonly why?: string;
  readonly actionLabel?: string;
  readonly action?: ServiceAction;
  /** Text for a bug report, when Sigo could not start. */
  readonly details?: string;
}

function updateDesktopAction(updater: UpdaterSnapshot | undefined) {
  if (!updater || updater.disabled) return {};
  return updater.state === "readyToRestart"
    ? { actionLabel: "Restart", action: "restartDesktop" as const }
    : { actionLabel: "Update", action: "updateDesktop" as const };
}

function startFailure(snap: ComputerSnapshot): ServiceProblem {
  const failed = snap.startupFailureCount;
  const message = snap.startupFailureMessage.replace(/\.$/, "");
  const problem = {
    title: "Sigo couldn't start on this computer",
    actionLabel: "Try again",
    action: "goOnline" as const,
  };
  // Desktop refused to run a damaged or changed computer service, so there are no attempts to count.
  if (snap.startupFailureCode === "runtime_rejected") return { ...problem, why: message };
  if (failed === 0) return problem;
  const at = new Date(snap.startupFailureAtMs);
  const time = at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const times = `${failed} ${failed === 1 ? "time" : "times"}`;
  return {
    ...problem,
    why: `${message}. Failed ${times}, last at ${time}`,
    details: [
      `Sigo ${snap.startupFailureVersion} failed to start ${times}`,
      snap.startupFailureMessage,
      snap.startupFailureCode,
      at.toISOString(),
    ].join(" | "),
  };
}

/** What stops this computer, in the words of `DeskComputerService.dc.html`. Nothing while it works. */
export function describeServiceProblem(
  snap: ComputerSnapshot,
  updater?: UpdaterSnapshot,
): ServiceProblem | undefined {
  const version = snap.incompatibleDaemonVersion || "a version";
  if (snap.servicePhase === "updateDesktop") {
    return {
      title: "Update Sigo to reach this computer",
      why: `It runs ${version}, newer than this app`,
      ...updateDesktopAction(updater),
    };
  }
  if (snap.servicePhase === "updateComputer") {
    const title = "This computer needs an update";
    return snap.canUpdateComputer
      ? {
          title,
          why: `It runs ${version}, too old for this app`,
          actionLabel: "Update",
          action: "updateComputer",
        }
      : {
          title,
          why: "Run sigo update in a terminal on this computer",
          actionLabel: "Try again",
          action: "retry",
        };
  }
  if (snap.servicePhase === "startFailed" || snap.startupFailureCount > 0) {
    return startFailure(snap);
  }
  if (snap.servicePhase === "attention") {
    return {
      title: "Your other devices can't reach this computer",
      actionLabel: "Go online",
      action: "goOnline",
    };
  }
  return undefined;
}

/** The main window's words until the workbench can open (`DeskComputerOffline.dc.html`). */
export function describeStartupRecovery(
  snap: ComputerSnapshot,
  updater?: UpdaterSnapshot,
): ServiceProblem {
  const why = "Your terminals are here once it is back";
  const problem = describeServiceProblem(snap, updater);
  if (!problem) {
    return ["offline", "removed"].includes(snap.servicePhase)
      ? { title: "This computer is offline", why, actionLabel: "Go online", action: "goOnline" }
      : { title: "Going online…", why };
  }
  if (snap.servicePhase === "attention" && !problem.why) {
    return { ...problem, title: "Sigo can't reach this computer", why, actionLabel: "Try again" };
  }
  return snap.servicePhase === "updateDesktop"
    ? { ...problem, title: "Update Sigo to continue" }
    : problem;
}

export interface ReachState {
  /** What the person asked for, so it stays on while Sigo is getting there or cannot. */
  readonly on: boolean;
  readonly note: string;
  /** Another program keeps this computer online, so the switch cannot turn it off. */
  readonly locked: boolean;
}

export function describeReach(snap: ComputerSnapshot): ReachState {
  const phase = snap.servicePhase;
  if (snap.daemonHolder === "cli" && phase === "running") {
    return {
      on: true,
      locked: true,
      note: "Started from your terminal. Stop it there to go offline",
    };
  }
  const notes: Readonly<Record<string, string>> = {
    starting: "Going online…",
    restarting: "Going online…",
    updating: "Updating…",
  };
  return {
    on: phase !== "offline" && phase !== "removed",
    locked: false,
    note: notes[phase] ?? "Even after you quit Sigo",
  };
}

/** Why Start at login is not what the person chose. The way out is always Login Items. */
export const LOGIN_ITEM_NOTES: Readonly<Record<LoginItemIssue, string>> = {
  none: "",
  needsApproval: "Allow Sigo in System Settings to use this.",
  turnOnFailed: "macOS did not turn this on. Try again, or add Sigo in Login Items.",
  turnOffFailed: "macOS did not turn this off. Remove Sigo in Login Items.",
  legacyItemKept: "An older version of Sigo still starts at login. Remove it in Login Items.",
};
