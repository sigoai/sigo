import { useRef } from "react";

/**
 * Runs what an item of a menu does once the menu is gone. A menu keeps the keyboard while it is open
 * and then gives it back to its trigger, so an item that moves the keyboard has to come after that.
 */
export function useAfterMenu() {
  const next = useRef<() => void>(undefined);
  return {
    after: (run: () => void) => () => {
      next.current = run;
    },
    onCloseAutoFocus: (event: Event) => {
      const run = next.current;
      next.current = undefined;
      if (!run) return;
      event.preventDefault();
      run();
    },
  };
}
