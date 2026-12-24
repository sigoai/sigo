import type { LivePreviewWindowVm } from "sigo-native";

/** What a button in the window does. */
export type LivePreviewAction = "tryAgain" | "openTerminal" | "openBot";

export interface LivePreviewButton {
  readonly action: LivePreviewAction;
  readonly label: string;
}

/** What the card says while it has no page (`DeskLivePreview`). */
export interface LivePreviewMessage {
  readonly kind: "waiting" | "stopped";
  readonly title: string;
  readonly detail?: string;
  /** The main button is the last one. */
  readonly buttons: readonly LivePreviewButton[];
}

const TRY_AGAIN: LivePreviewButton = { action: "tryAgain", label: "Try again" };

export function computerName(vm: LivePreviewWindowVm): string {
  return vm.computer || "The computer";
}

/** `null` while the page is on screen. */
export function livePreviewMessage(vm: LivePreviewWindowVm): LivePreviewMessage | null {
  const computer = computerName(vm);
  switch (vm.state) {
    case "ready":
    case "reconnecting":
    case "offline":
      return null;
    case "opening":
      return { kind: "waiting", title: "Opening the preview…", buttons: [] };
    case "slow":
      return {
        kind: "waiting",
        title: "Still opening the preview",
        detail: `${computer} has not answered yet.`,
        buttons: [TRY_AGAIN],
      };
    case "waking":
      return {
        kind: "waiting",
        title: vm.computer ? `Starting ${computer}…` : "Starting the computer…",
        detail: "It sleeps while nobody uses it.",
        buttons: [],
      };
    case "offlineAtOpen":
      return {
        kind: "stopped",
        title: `${computer} is offline`,
        detail: "It may be asleep. The preview opens by itself when it is back.",
        buttons: [TRY_AGAIN],
      };
    case "serverStopped":
      return vm.hasTerminal
        ? {
            kind: "stopped",
            title: "The site is not running any more",
            detail: `It ran in a terminal on ${vm.computer || "the computer"}. Start it again there and the preview comes back by itself.`,
            buttons: [TRY_AGAIN, { action: "openTerminal", label: "Open terminal" }],
          }
        : {
            kind: "stopped",
            title: "The site is not running any more",
            detail: `Start it again on ${vm.computer || "the computer"} and the preview comes back by itself.`,
            buttons: [TRY_AGAIN],
          };
    case "expired":
      return {
        kind: "stopped",
        title: "This preview has ended",
        detail: "Sigo could not renew it. Reopen it to go back to the page you were on.",
        buttons: [{ action: "tryAgain", label: "Reopen preview" }],
      };
    case "unavailable":
      return {
        kind: "stopped",
        title: "This preview has ended",
        detail: "What it showed was replaced or removed. The Bot has the latest result.",
        buttons: [{ action: "openBot", label: `Open ${vm.bot || "the Bot"}` }],
      };
  }
}

/** Reload does the same as `Try again` where the board offers it. */
export function canReload(vm: LivePreviewWindowVm): boolean {
  return (
    livePreviewMessage(vm) === null || vm.state === "offlineAtOpen" || vm.state === "serverStopped"
  );
}
