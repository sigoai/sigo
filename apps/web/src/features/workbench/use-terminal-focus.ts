// Focus handoff for Terminal Peek and layout panes.
import type { TerminalReference } from "@sigo/terminals/contract";
import type { RefObject } from "react";
import { useEffect, useEffectEvent } from "react";

import { useDesktopFocus } from "../desktop/desktop-focus.ts";
import { settlePaneFocus, usePaneFocusRequest } from "./pane-requests.ts";
import { useOptionalWorkbenchStores } from "./workbench-stores.tsx";
import type { PanePosition } from "./workspace-position.ts";

export interface TerminalFocusOptions {
  reference: TerminalReference;
  peek: boolean;
  viewport: RefObject<HTMLDivElement | null>;
  pane: PanePosition | undefined;
  viewing: boolean;
  visible: boolean;
  enterInput: () => void;
}

export function useTerminalFocus(options: TerminalFocusOptions) {
  const { reference, peek, viewport, pane, viewing, visible, enterInput } = options;
  const stores = useOptionalWorkbenchStores();
  const focusHandlers = useDesktopFocus(reference, peek);
  const paneFocus = usePaneFocusRequest(reference, pane);
  const focusRequested = paneFocus !== undefined;

  // On direct entry or reconnect, move focus to the viewport only if focus is still on the document root; preserve focus already set by navigation or shortcuts.
  const focusPeekViewport = useEffectEvent(() => {
    const active = document.activeElement;
    const element = viewport.current;
    if (!element || !element.clientWidth || !element.clientHeight) return false;
    if (active && active !== document.body) return true;
    element.focus({ preventScroll: true });
    return element.contains(document.activeElement);
  });
  // Viewport is hidden until the first frame renders (cannot receive focus), so defer focus until viewing begins.
  useEffect(() => {
    const element = viewport.current;
    if (!peek || !viewing || !visible || !element || focusPeekViewport()) return;
    const observer = new ResizeObserver(() => {
      if (focusPeekViewport()) observer.disconnect();
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [viewport, peek, viewing, visible]);

  // Main area requests focus for this pane (newly created pane or focus returned after dismissing a modal): focus the terminal viewport and clear the request.
  const focusPane = useEffectEvent(() => {
    if (!paneFocus) return;
    const output = viewport.current;
    const anchor = paneFocus.navigation?.target;
    const stillOwnsFocus =
      !anchor || (anchor === document.activeElement && anchor.contains(output));
    if (stillOwnsFocus) {
      output?.focus({ preventScroll: true });
      if (!output?.contains(document.activeElement)) return;
      if (paneFocus.input) enterInput();
    }
    settlePaneFocus(stores, paneFocus);
  });
  useEffect(() => {
    if (paneFocus && viewing && visible) focusPane();
  }, [paneFocus, viewing, visible]);

  return { focusHandlers, focusRequested };
}
