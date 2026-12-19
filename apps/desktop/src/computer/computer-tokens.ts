import { BRAND_ACCENT, COLOR_TOKENS, RADIUS } from "@sigo/design-tokens";
import type { ComputerSnapshot } from "sigo-native";

import { resolveNativeColor } from "../tokens.ts";

export interface ComputerVisualTokens {
  readonly accent: string;
  readonly surfaceCard: string;
  readonly surfaceGroup: string;
  readonly fg: string;
  readonly fgMuted: string;
  readonly lineHair: string;
  readonly fillRegular: string;
  readonly statusAttention: string;
  readonly danger: string;
  readonly cardRadius: number;
  readonly capsuleRadius: number;
  readonly surfaceCardUsage: string;
}

/**
 * Semantic design tokens aligned with `DeskComputerService`, `DeskStateCoreLost`,
 * `DeskComputerTray`, and `DeskSettingsGeneral` design boards (ADR-0087 section 10).
 */
export function computerVisualTokens(scheme: "dark" | "light" = "dark"): ComputerVisualTokens {
  const mode = scheme === "dark" ? "web-dark" : "web-light";
  return {
    accent: scheme === "dark" ? BRAND_ACCENT.dark : BRAND_ACCENT.light,
    surfaceCard: resolveNativeColor("surface-card", mode),
    surfaceGroup: resolveNativeColor("surface-group", mode),
    fg: resolveNativeColor("fg", mode),
    fgMuted: resolveNativeColor("fg-muted", mode),
    lineHair: resolveNativeColor("line-hair", mode),
    fillRegular: resolveNativeColor("fill-regular", mode),
    statusAttention: resolveNativeColor("status-attention", mode),
    danger: resolveNativeColor("danger", mode),
    cardRadius: RADIUS.card,
    capsuleRadius: RADIUS.full,
    surfaceCardUsage: COLOR_TOKENS["surface-card"].usage,
  };
}

export interface ServiceCopy {
  readonly label: string;
  readonly description: string;
  readonly actionLabel?: string;
  readonly actionKind?: "goOffline" | "goOnline" | "retry";
}

/**
 * Resolves canonical `DeskComputerService.dc.html` copy for each `servicePhase`.
 */
export function describeComputerService(snap: ComputerSnapshot): ServiceCopy {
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
        description: "The computer service requires a newer Desktop to connect.",
      };
    case "updateComputer":
      return {
        label: "This computer needs an update",
        description: "The computer service is too old for this Desktop.",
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
