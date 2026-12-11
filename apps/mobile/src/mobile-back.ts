import { useEffect, useEffectEvent } from "react";
import { BackHandler } from "react-native";

// Mobile Android hardware back button (SIGO-615):
// Handled by the navigation shell with priority: pairing > pop detail stack > system (exit on root tabs).
// Child views (Settings, Project detail, screen-text reader modal) register their own back handlers after mount,
// so React Native's LIFO BackHandler invokes them first without duplicating checks here.

export type MobileBackTarget = "close-pairing" | "pop" | "system";

export interface MobileBackState {
  /** Pairing confirmation screen is open. */
  pairing: boolean;
  /** At least one detail screen (Bot conversation or Terminal) is pushed onto the stack. */
  canPop: boolean;
}

/** Where a hardware back press should go; `system` leaves it unconsumed so the OS exits the app. */
export function mobileBackTarget({ pairing, canPop }: MobileBackState): MobileBackTarget {
  if (pairing) return "close-pairing";
  if (canPop) return "pop";
  return "system";
}

/**
 * Register mobile hardware back handling. Skipped when `enabled=false` (iPad two-column layout).
 * Registered once while reading the latest navigation state so stack changes do not re-order it
 * behind later-mounted Settings or Project detail screens, keeping their back handlers higher priority.
 */
export function useMobileBack({
  enabled,
  pairing,
  canPop,
  onClosePairing,
  onPop,
}: {
  enabled: boolean;
  pairing: boolean;
  canPop: boolean;
  onClosePairing: () => void;
  onPop: () => void;
}): void {
  const handleBack = useEffectEvent(() => {
    const target = mobileBackTarget({ pairing, canPop });
    if (target === "close-pairing") {
      onClosePairing();
      return true;
    }
    if (target === "pop") {
      onPop();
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
