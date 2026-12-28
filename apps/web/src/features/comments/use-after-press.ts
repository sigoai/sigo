import { useEffect, useRef } from "react";

/**
 * Runs something now, or when the press that is under way has ended. A field shrinks when it loses the focus, and what
 * was pressed must not move away before the press reaches it.
 */
export function useAfterPress(): (run: () => void) => void {
  const pressed = useRef(false);
  const waiting = useRef<(() => void) | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const options = { capture: true, signal: controller.signal };
    let timer = 0;
    const onDown = () => {
      pressed.current = true;
    };
    const runWaiting = () => {
      window.clearTimeout(timer);
      const run = waiting.current;
      waiting.current = null;
      run?.();
    };
    const onEnd = () => {
      pressed.current = false;
      // Its click comes right away, unless the press ended somewhere else.
      if (waiting.current) timer = window.setTimeout(runWaiting);
    };
    window.addEventListener("pointerdown", onDown, options);
    window.addEventListener("pointerup", onEnd, options);
    window.addEventListener("pointercancel", onEnd, options);
    // A drag has no end of its own here.
    window.addEventListener("dragend", onEnd, options);
    // What was pressed hears of the click first.
    window.addEventListener("click", runWaiting, { signal: controller.signal });
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, []);
  return (run) => {
    if (pressed.current) waiting.current = run;
    else run();
  };
}
