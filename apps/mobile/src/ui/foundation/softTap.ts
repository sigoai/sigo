// The one tap that the phone gives back (decision 0279): something was sent, answered or accepted, or something waits for
// the person while they look. Nothing else taps, or it would mean nothing.
import * as Haptics from "expo-haptics";
import { useEffect, useRef } from "react";

export function softTap(): void {
  // A phone without the motor says nothing.
  void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => undefined);
}

/**
 * Taps when something begins to wait while the person looks. What waited already when they came is no news. `looks` is
 * false until everything was read once.
 */
export function useTapWhenItWaits(waits: boolean, looks: boolean): void {
  /** Undefined while nobody looks. */
  const before = useRef<boolean>(undefined);
  useEffect(() => {
    if (looks && waits && before.current === false) softTap();
    before.current = looks ? waits : undefined;
  }, [waits, looks]);
}
