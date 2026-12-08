import { useEffect, useEffectEvent } from "react";
import { BackHandler } from "react-native";

// Mobile Android hardware back button (SIGO-202 A1): Terminal back handling cannot live inside the Terminal screen --
// after opening a Terminal on phone, Home (Inbox / Spaces) overlays the Terminal while the Terminal stays mounted, so its handler would swallow back presses on Home.
// Place it in the overlay-aware Home shell instead, deciding by top-most visible screen: pairing > overlay back to Terminal > Terminal back to Inbox > system.
// Space detail and settings screens register their own back handlers; because they mount later, React Native invokes them first without duplicating checks here.

export type MobileBackTarget = "close-pairing" | "close-overlay" | "open-inbox" | "system";

export interface MobileBackState {
  /** Pairing confirmation screen is open. */
  pairing: boolean;
  /** A Terminal is open; Home may overlay it, or no Terminal is open (cold launch directly to Home). */
  hasTerminal: boolean;
  /** Home (Inbox / Spaces) overlays the Terminal. */
  overlay: boolean;
}

/** Where a hardware back press should go; `system` leaves it unconsumed so the OS exits the app. */
export function mobileBackTarget({
  pairing,
  hasTerminal,
  overlay,
}: MobileBackState): MobileBackTarget {
  if (pairing) return "close-pairing";
  if (!hasTerminal) return "system";
  if (overlay) return "close-overlay";
  return "open-inbox";
}

/**
 * Register mobile hardware back handling. Skipped when `enabled=false` (iPad two-column layout), matching prior behavior.
 * Registered once while reading the latest overlay/Terminal state so overlay changes do not re-order it behind
 * later-mounted Space detail or settings screens, keeping their back handlers higher priority.
 */
export function useMobileBack({
  enabled,
  pairing,
  hasTerminal,
  overlay,
  onClosePairing,
  onCloseOverlay,
  onOpenInbox,
}: {
  enabled: boolean;
  pairing: boolean;
  hasTerminal: boolean;
  overlay: boolean;
  onClosePairing: () => void;
  onCloseOverlay: () => void;
  onOpenInbox: () => void;
}): void {
  const handleBack = useEffectEvent(() => {
    const target = mobileBackTarget({ pairing, hasTerminal, overlay });
    if (target === "close-pairing") {
      onClosePairing();
      return true;
    }
    if (target === "close-overlay") {
      onCloseOverlay();
      return true;
    }
    if (target === "open-inbox") {
      onOpenInbox();
      return true;
    }
    return false;
  });
  useEffect(() => {
    if (!enabled) return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", handleBack);
    return () => subscription.remove();
  }, [enabled]);
}
