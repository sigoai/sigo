import { ELEVATION } from "@sigo/design-tokens";
import type { ScratchSnapshot } from "sigo-native";

export function scratchSheetStatusCopy(current: ScratchSnapshot): string {
  switch (current.phase) {
    case "opening":
      return "Opening Scratch terminal...";
    case "core_lost":
      return current.error || "The computer disconnected. Reconnect to continue using Scratch.";
    case "error":
      return current.error || "Could not open the Scratch terminal.";
    case "needs_space":
      return "Choose a Space to open Scratch.";
    default:
      return current.error;
  }
}

export function scratchSheetStatusAction(current: ScratchSnapshot): string | null {
  if (current.phase === "error" || current.recoveryAction === "retry") return "Retry";
  if (current.phase === "core_lost" || current.recoveryAction === "reconnect") return "Reconnect";
  return null;
}

export function scratchSheetContentStyle(dimmed: boolean, exiting: boolean) {
  return dimmed
    ? { opacity: 0.45, filter: "saturate(0)", pointerEvents: "none" as const }
    : { pointerEvents: exiting ? ("none" as const) : ("auto" as const) };
}

export function scratchSheetShadow(theme: string | undefined): string {
  return theme === "light" ? ELEVATION.overlay["web-light"] : ELEVATION.overlay["web-dark"];
}

export function scratchSheetOpenAsPaneClass(canOpen: boolean): string {
  return canOpen
    ? "h-[28px] shrink-0 flex-row items-center gap-2 px-3 rounded-(--radius-capsule) bg-fill-regular hover:bg-fill-hover active:bg-fill-selected cursor-default select-none focus-visible:outline-2 focus-visible:outline-line-focus"
    : "h-[28px] shrink-0 flex-row items-center gap-2 px-3 rounded-(--radius-capsule) bg-fill-regular opacity-45 cursor-default select-none";
}

export function scratchSheetPillClass(active: boolean): string {
  return active
    ? "w-[36px] h-[4px] rounded-(--radius-capsule) bg-line-focus"
    : "w-[36px] h-[4px] rounded-(--radius-capsule) bg-fill-strong";
}
