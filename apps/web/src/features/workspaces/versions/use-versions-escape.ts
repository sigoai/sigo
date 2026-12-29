import { useEffect, useEffectEvent } from "react";
export function useVersionsEscape(open: boolean, close: () => void) {
  const closeHistory = useEffectEvent(close);
  useEffect(() => {
    if (!open) return;
    function escape(e: KeyboardEvent) {
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing) return;
      e.preventDefault();
      closeHistory();
    }
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [open]);
}
