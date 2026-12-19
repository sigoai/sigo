import { resolveNativeColor } from "../tokens.ts";

export interface ComputersVisualTokens {
  readonly surfaceCard: string;
  readonly surfaceGroup: string;
  readonly fg: string;
  readonly fgMuted: string;
  readonly fgSubtle: string;
  readonly lineHair: string;
  readonly fillRegular: string;
  readonly fillSelected: string;
  readonly statusDone: string;
  readonly statusAttention: string;
  readonly danger: string;
}

/**
 * Resolves semantic visual tokens from `@sigo/design-tokens` aligned with `DeskDevices`,
 * `WebEnvironments`, and `DeskComputerOffline` design boards (ADR-0087 section 10).
 */
export function computersVisualTokens(scheme: "dark" | "light" = "dark"): ComputersVisualTokens {
  const mode = scheme === "dark" ? "web-dark" : "web-light";
  return {
    surfaceCard: resolveNativeColor("surface-card", mode),
    surfaceGroup: resolveNativeColor("surface-group", mode),
    fg: resolveNativeColor("fg", mode),
    fgMuted: resolveNativeColor("fg-muted", mode),
    fgSubtle: resolveNativeColor("fg-subtle", mode),
    lineHair: resolveNativeColor("line-hair", mode),
    fillRegular: resolveNativeColor("fill-regular", mode),
    fillSelected: resolveNativeColor("fill-selected", mode),
    statusDone: resolveNativeColor("status-done", mode),
    statusAttention: resolveNativeColor("status-attention", mode),
    danger: resolveNativeColor("danger", mode),
  };
}

/** Formats the `My computers` quota line matching `DeskDevices`. */
export function formatComputerQuota(count: number, quota: number): string {
  if (quota > 0) {
    return `${count} of ${quota} · phones and browsers don't use a slot`;
  }
  return `${count} linked`;
}

/** Formats canonical status text for one computer row. */
export function formatComputerStatusLabel(status: string, isSelf: boolean): string {
  if (isSelf) {
    return "This computer · Online";
  }
  switch (status) {
    case "online":
      return "Online";
    case "pending_approval":
      return "Waiting for approval on this computer";
    case "refused":
      return "This computer refused access";
    case "connecting":
      return "Connecting...";
    default:
      return "Computer offline";
  }
}

/** Formats the verification code line for pending new-device approval (`GLOSSARY.md`). */
export function formatVerificationCode(code: string): string {
  return `Verification code ${code}`;
}

/** Formats the remove-computer confirmation dialog title matching `WebEnvironments` / `DeskDevices`. */
export function formatRemoveComputerTitle(name: string): string {
  return `Remove ${name}?`;
}
