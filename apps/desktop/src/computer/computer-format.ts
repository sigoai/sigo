import type { ComputerSnapshot, UpdaterSnapshot } from "sigo-native";

export function hasComputerNotice(snap: ComputerSnapshot | undefined): boolean {
  return Boolean(
    snap &&
    (snap.degradedCount > 0 ||
      snap.startupFailureCode ||
      snap.actionError ||
      ["attention", "startFailed", "updateDesktop", "updateComputer"].includes(snap.servicePhase)),
  );
}

export interface ServiceCopy {
  readonly label: string;
  readonly description: string;
  readonly actionLabel?: string;
  readonly actionKind?:
    | "goOffline"
    | "goOnline"
    | "retry"
    | "updateComputer"
    | "updateDesktop"
    | "restartDesktop";
}

/**
 * Resolves canonical `DeskComputerService.dc.html` copy for each `servicePhase`.
 */
export function describeComputerService(
  snap: ComputerSnapshot,
  updater?: UpdaterSnapshot,
): ServiceCopy {
  if (snap.daemonHolder === "cli" && snap.servicePhase === "running") {
    return {
      label: "Computer service running via CLI",
      description: `Connected to the Host daemon started from your terminal (PID ${snap.daemonPid}).`,
    };
  }
  switch (snap.servicePhase) {
    case "running":
      return {
        label: "Computer service is running",
        description: "Sigo stays running on this computer after you quit the app.",
        actionLabel: "Go offline",
        actionKind: "goOffline",
      };
    case "degraded":
      return {
        label: "Computer service is running",
        description: "Some features need attention. Everything else keeps working.",
        actionLabel: "Go offline",
        actionKind: "goOffline",
      };
    case "offline":
      return {
        label: "Computer offline",
        description: "Other devices cannot connect until you go online.",
        actionLabel: "Go online",
        actionKind: "goOnline",
      };
    case "restarting":
      return {
        label: "Restarting computer service",
        description: "Reconnecting to this computer automatically.",
      };
    case "updating":
      return {
        label: "Updating this computer",
        description: "Installing the computer service that matches this version of Desktop.",
      };
    case "startFailed":
      return {
        label: "Computer service needs attention",
        description: "Sigo could not start on this computer. Go online to try again.",
        actionLabel: "Go online",
        actionKind: "goOnline",
      };
    case "attention":
      return {
        label: "Computer service needs attention",
        description: "Try again to restore access from your other devices.",
        actionLabel: "Go online",
        actionKind: "goOnline",
      };
    case "updateDesktop":
      return {
        label: "Desktop needs an update",
        description:
          updater?.disabled || !updater
            ? "Install the latest Desktop to connect to this computer."
            : "The computer service requires a newer Desktop to connect.",
        ...(!updater || updater.disabled
          ? {}
          : updater.state === "readyToRestart"
            ? { actionLabel: "Restart to update", actionKind: "restartDesktop" as const }
            : { actionLabel: "Update Desktop", actionKind: "updateDesktop" as const }),
      };
    case "updateComputer":
      return {
        label: "This computer needs an update",
        description: snap.canUpdateComputer
          ? "The computer service is too old for this Desktop."
          : "Run sigo update on this computer, then try again.",
        actionLabel: snap.canUpdateComputer ? "Update this computer" : "Try again",
        actionKind: snap.canUpdateComputer ? "updateComputer" : "retry",
      };
    case "removed":
      return {
        label: "Computer service removed",
        description: "The background service and its system registration were removed.",
        actionLabel: "Go online",
        actionKind: "goOnline",
      };
    default:
      return {
        label: "Starting computer service",
        description: "Other devices can connect once the service is ready.",
      };
  }
}

/**
 * Formats startup failure headline matching `DeskComputerService` (`state=startFailed`).
 */
export function formatStartupFailureHeadline(snap: ComputerSnapshot): string {
  const version = snap.startupFailureVersion || "Sigo";
  const count = Math.max(snap.startupFailureCount, 1);
  const times = count === 1 ? "time" : "times";
  return `Sigo ${version} failed to start ${count} ${times}`;
}
