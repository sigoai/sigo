import type { ComputerSnapshot, HostService, LoginItemIssue, UpdaterSnapshot } from "sigo-native";

import { type EmptyArtShape, timeAgo } from "../ui/index.ts";

export type ServiceAction =
  | "turnOff"
  | "turnOn"
  | "tryAgain"
  | "reconnect"
  | "openLoginItems"
  | "updateDesktop"
  | "restartDesktop";

/** What the service needs from the person, in the words of the `DeskComputer*` boards. */
export interface ServiceProblem {
  readonly title: string;
  /** What it means for the terminals, when it takes the place of them in the main window. */
  readonly page?: { readonly detail: string; readonly shape: EmptyArtShape };
  /** The same in Settings. Without it, Settings says so with its switch. */
  readonly note?: string;
  readonly actionLabel?: string;
  readonly action?: ServiceAction;
  /** Text for a bug report. */
  readonly details?: string;
}

const COUNTS = ["", "once", "twice", "three times", "four times", "five times"] as const;

function startFailed(service: Extract<HostService, { kind: "startFailed" }>): ServiceProblem {
  const { attempts, damaged, details } = service;
  const tried = attempts > 0 ? `It tried ${COUNTS[attempts] ?? `${attempts} times`}. ` : "";
  const reinstall = "Sigo is damaged or was changed. Reinstall it, then try again.";
  return {
    title: "Sigo could not start on this computer",
    page: {
      detail: damaged ? reinstall : "Your files and saved conversations are not affected.",
      shape: "computer",
    },
    note: damaged ? reinstall : `${tried}Your files are not affected.`,
    actionLabel: "Try again",
    action: "tryAgain",
    ...(details ? { details } : {}),
  };
}

function updateDesktopAction(updater: UpdaterSnapshot | undefined) {
  if (!updater || updater.disabled) return {};
  const ready = updater.state.kind === "ready";
  return {
    actionLabel: ready ? "Restart Sigo" : "Update Sigo",
    action: ready ? ("restartDesktop" as const) : ("updateDesktop" as const),
  };
}

/** Nothing while the service works, or gets there by itself in less than a second. */
export function describeService(
  service: HostService,
  updater?: UpdaterSnapshot,
): ServiceProblem | undefined {
  switch (service.kind) {
    case "loading":
    case "starting":
    case "running":
      return undefined;
    case "updating":
      return {
        title: "Updating Sigo on this computer",
        page: {
          detail: "Your terminals keep running and will be here in a moment.",
          shape: "computer",
        },
      };
    case "unreachable":
      return {
        title: "Your other devices cannot reach this computer",
        note: `The connection was lost ${timeAgo(service.lostAtMs)}. Your terminals here are not affected.`,
        actionLabel: "Reconnect",
        action: "reconnect",
      };
    case "updateFailed":
      return {
        title: "Sigo could not finish its update",
        ...(service.terminalsOpen
          ? {}
          : {
              page: {
                detail: "Your terminals keep running, but this app cannot show them yet.",
                shape: "computer",
              },
            }),
        note: "The previous version still runs your terminals.",
        actionLabel: "Try again",
        action: "tryAgain",
        details: service.details,
      };
    case "blocked": {
      const closed = "macOS has turned it off, so your terminals cannot open here.";
      return {
        title: "Allow Sigo to run in the background",
        ...(service.terminalsOpen
          ? { note: "macOS has turned it off. Your open terminals are not affected." }
          : { page: { detail: closed, shape: "power" }, note: closed }),
        actionLabel: "Open Login Items",
        action: "openLoginItems",
      };
    }
    case "turnedOff":
      return {
        title: "Sigo is turned off on this computer",
        page: {
          detail: "Turn it on to use your terminals here and on your phone.",
          shape: "power",
        },
        actionLabel: "Turn on",
        action: "turnOn",
      };
    case "startFailed":
      return startFailed(service);
    case "updateDesktop":
      return {
        title: "Update Sigo to open your terminals",
        page: { detail: "It takes a minute, and your agents keep running.", shape: "computer" },
        note: "The app is older than what runs your terminals. Your agents keep running.",
        ...updateDesktopAction(updater),
      };
  }
}

/** Settings has something to say about this computer. */
export function hasComputerNotice(snap: ComputerSnapshot | undefined): boolean {
  if (!snap) return false;
  return Boolean(snap.degradedCount > 0 || snap.actionError || describeService(snap.service)?.note);
}

export interface ReachState {
  /** What the person asked for, so it stays on while Sigo is getting there or cannot. */
  readonly on: boolean;
  readonly note: string;
}

export function describeReach({ kind }: HostService): ReachState {
  const notes: Partial<Record<HostService["kind"], string>> = {
    starting: "Starting…",
    updating: "Updating…",
  };
  return { on: kind !== "turnedOff", note: notes[kind] ?? "Even after you quit Sigo" };
}

/** Why Start at login is not what the person chose. The way out is always Login Items. */
export const LOGIN_ITEM_NOTES: Readonly<Record<LoginItemIssue, string>> = {
  none: "",
  needsApproval: "Allow Sigo in System Settings to use this.",
  turnOnFailed: "macOS did not turn this on. Try again, or add Sigo in Login Items.",
  turnOffFailed: "macOS did not turn this off. Remove Sigo in Login Items.",
  legacyItemKept: "An older version of Sigo still starts at login. Remove it in Login Items.",
};
