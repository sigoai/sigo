import { useEffect, useState } from "react";

/** A page that nobody touched for this long may stand open in front of an empty chair. */
const LOOKS_FOR_MS = 2 * 60_000;
const TOUCHES = ["pointerdown", "pointermove", "keydown", "wheel", "focus"] as const;

/** Whether a person looks at this page: it is on the screen, and they used it a moment ago. */
export function usePersonLooks(): boolean {
  const [looks, setLooks] = useState(() => !document.hidden);
  useEffect(() => {
    let touchedAt = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    function wait() {
      const left = touchedAt + LOOKS_FOR_MS - Date.now();
      if (left > 0) timer = setTimeout(wait, left);
      else {
        timer = undefined;
        setLooks(false);
      }
    }
    function touched() {
      if (document.hidden) return;
      touchedAt = Date.now();
      // Moving the pointer only notes the time: one timer is enough.
      if (timer !== undefined) return;
      setLooks(true);
      wait();
    }
    function shown() {
      if (!document.hidden) return touched();
      clearTimeout(timer);
      timer = undefined;
      setLooks(false);
    }
    shown();
    for (const touch of TOUCHES) window.addEventListener(touch, touched, { passive: true });
    document.addEventListener("visibilitychange", shown);
    return () => {
      clearTimeout(timer);
      for (const touch of TOUCHES) window.removeEventListener(touch, touched);
      document.removeEventListener("visibilitychange", shown);
    };
  }, []);
  return looks;
}
