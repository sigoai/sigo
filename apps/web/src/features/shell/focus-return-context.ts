import { createContext, use } from "react";

export interface OverlayFocusController {
  captureFocus(this: void, preferred?: HTMLElement | null): number;
  restoreFocus(this: void, generation: number, fallback?: () => void): void;
}

const NOOP_OVERLAY_FOCUS: OverlayFocusController = {
  captureFocus: () => 0,
  restoreFocus: (_generation, fallback) => {
    fallback?.();
  },
};

export const OverlayFocusContext = createContext<OverlayFocusController>(NOOP_OVERLAY_FOCUS);

/** Reads overlay focus capture/restore hooks when mounted inside a shell overlay host; no-op fallback standalone. */
export function useOverlayFocus(): OverlayFocusController {
  return use(OverlayFocusContext);
}
