import { BRAND_ACCENT } from "@sigo/design-tokens";

import { resolveNativeColor } from "../tokens.ts";

export interface AccountVisualTokens {
  readonly accent: string;
  readonly surfaceCard: string;
  readonly surfaceModal: string;
  readonly fg: string;
  readonly fgMuted: string;
  readonly lineHair: string;
  readonly fillRegular: string;
  readonly fillSelected: string;
  readonly danger: string;
}

/**
 * Resolves semantic visual tokens from `@sigo/design-tokens` aligned with the `DeskDevices`
 * and `DeskSettingsGeneral` design boards (ADR-0087 section 10).
 */
export function accountVisualTokens(scheme: "dark" | "light" = "dark"): AccountVisualTokens {
  const mode = scheme === "dark" ? "web-dark" : "web-light";
  return {
    accent: scheme === "dark" ? BRAND_ACCENT.dark : BRAND_ACCENT.light,
    surfaceCard: resolveNativeColor("surface-card", mode),
    surfaceModal: resolveNativeColor("surface-modal", mode),
    fg: resolveNativeColor("fg", mode),
    fgMuted: resolveNativeColor("fg-muted", mode),
    lineHair: resolveNativeColor("line-hair", mode),
    fillRegular: resolveNativeColor("fill-regular", mode),
    fillSelected: resolveNativeColor("fill-selected", mode),
    danger: resolveNativeColor("danger", mode),
  };
}

/** Formats the CLI-linked notice copy matching `DeskDevices` (`account=cliLinked`). */
export function formatCliLinkedNotice(accountName: string): string {
  const trimmed = accountName.trim();
  if (trimmed.length > 0) {
    return `Already linked to ${trimmed} with sigo computer link. Sign in to manage it here.`;
  }
  return "Already linked with sigo computer link. Sign in to manage it here.";
}

/** Formats the server provenance line matching `DeskDevices` (`DP-047`). */
export function formatServerDescription(official: boolean, serverHost: string): string {
  if (official) {
    return "Official · accounts and relay run on Sigo's service";
  }
  return serverHost ? `${serverHost} · self-hosted server` : "Self-hosted server";
}

/** Formats inline sign-in failure body copy matching `DeskDevices` (`account=failed`). */
export function formatFailureDescription(failureCode: string): string {
  switch (failureCode) {
    case "state_mismatch":
      return "The sign-in callback did not match this request. Try signing in again.";
    case "keychain_denied":
      return "Sigo could not save your session to Keychain. Unlock Keychain, then try again.";
    case "service_unreachable":
      return "Could not reach the Account service. Check your connection, then try again.";
    default:
      return "The browser did not return to Sigo. Check your connection, then try again.";
  }
}
