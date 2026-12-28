import { type Accessor, effect, signal } from "nsh";
import { SigoWebSurface, type WebSurfaceSnapshot } from "sigo-native";

import { pageInFront } from "../web-surface/index.ts";

/** The list over the page of a narrow window (rule M15). */
export function createSidebarOverlay(input: {
  readonly webSurface: () => WebSurfaceSnapshot | undefined;
}) {
  const open = signal(false);
  const close = () => open.set(false);
  /** Closes it without a choice: the terminal that was in use has the keyboard again. */
  const dismiss = () => {
    close();
    if (pageInFront(input.webSurface()).page !== "") return;
    void SigoWebSurface.focusPane("").catch(() => {
      // Non-fatal in standalone fixtures.
    });
  };
  return {
    isOpen: () => open(),
    close,
    dismiss,
    toggle() {
      if (open()) dismiss();
      else open.set(true);
    },
    /** A window that is wide again has the list beside its page. */
    closeWhen(wide: Accessor<boolean>) {
      effect(() => {
        if (wide() && open()) close();
      });
    },
  };
}
