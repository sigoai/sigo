import { useEffect, useEffectEvent, useRef } from "react";

/**
 * Inside the content of a dialog that opens over a terminal: gives the keyboard back as the content
 * leaves the page, to `to` or else to what had it before. Radix does this one task later, and a key
 * that comes in between is lost. As a child it runs after the focus trap around it has ended.
 */
export function KeyboardReturn({ to }: { to?: (() => void) | undefined }) {
  const before = useRef<Element | null>(null);
  const giveBack = useEffectEvent(() => {
    if (to) to();
    else if (before.current instanceof HTMLElement && before.current.isConnected)
      before.current.focus({ preventScroll: true });
  });
  useEffect(() => {
    before.current = document.activeElement;
    return () => giveBack();
  }, []);
  return null;
}
