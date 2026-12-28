import type { PressEvent } from "nsh";

/**
 * Handlers of a target that only brings something to the front. It acts as the button goes down, so
 * nobody waits for their own finger; going back is one more click. For a component to spread.
 */
export function opensOnPressDown(open: () => void) {
  /** The press that is held already opened it. */
  let opened = false;
  return {
    onPressDown: ({ clickCount }: Pick<PressEvent, "clickCount">) => {
      opened = clickCount === 1;
      if (opened) open();
    },
    onPress: ({ clickCount }: Pick<PressEvent, "clickCount">) => {
      // The keyboard and assistive technology press without a button that goes down.
      if (!opened || clickCount === 0) open();
    },
  };
}
