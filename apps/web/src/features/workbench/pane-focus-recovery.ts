import { useEffect, useEffectEvent, useLayoutEffect, useRef } from "react";

// When layout is changed elsewhere (Herdr App closes a pane after a program exits, or another device
// closes a pane) and the focused pane itself is removed, the focused element unmounts with it so the
// browser drops focus to body and keys stop reaching any terminal. Consistent with Herdr App, focus
// goes to the current focused pane in layout, keeping input active if it was active before. Removing
// a neighbor or collapsing a split no longer unmounts remaining panes (flat pane rendering, SIGO-339),
// so this only handles removal of the focused pane itself.

interface HeldFocus {
  spaceId: string;
  tabId: string;
  element: Element;
  /** Focus was inside the terminal input textarea (not just the output viewport). */
  input: boolean;
}

export interface PaneFocusRecoveryTarget {
  spaceId: string;
  tabId: string;
}

/**
 * Tracks the last focused element inside the main stage; if a commit leaves it detached and focus
 * drops to body, calls `restore` to hand focus to the current tab's focused pane. Moving focus out
 * of the stage intentionally (clicking the sidebar or empty space) keeps the element connected and
 * does not trigger recovery. When `deferred()` is true (a local layout change is still in flight
 * and will manage focus itself), skips recovery until a later commit.
 */
export function usePaneFocusRecovery(
  stage: HTMLElement | null,
  current: PaneFocusRecoveryTarget | undefined,
  restore: (input: boolean) => void,
  deferred: () => boolean,
): void {
  const held = useRef<HeldFocus>(undefined);
  useEffect(() => {
    if (!stage) return;
    function record(event: FocusEvent) {
      held.current = heldFocus(stage, event.target);
    }
    held.current = heldFocus(stage, document.activeElement);
    document.addEventListener("focusin", record, true);
    return () => document.removeEventListener("focusin", record, true);
  }, [stage]);

  const recover = useEffectEvent(() => {
    const previous = held.current;
    if (!previous || previous.element.isConnected || deferred()) return;
    held.current = undefined;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    if (previous.spaceId !== current?.spaceId || previous.tabId !== current.tabId) return;
    restore(previous.input);
  });
  // Verify after each commit: unmounting happens during commit, and the pane taking over focus is already connected here.
  useLayoutEffect(() => {
    recover();
  });
}

function heldFocus(stage: HTMLElement | null, target: EventTarget | null): HeldFocus | undefined {
  if (!stage || !(target instanceof Element) || !stage.contains(target)) return undefined;
  const panel = target.closest("[data-scene-space][data-scene-tab]");
  const spaceId = panel?.getAttribute("data-scene-space");
  const tabId = panel?.getAttribute("data-scene-tab");
  if (!spaceId || !tabId || !target.closest("[data-layout-pane]")) return undefined;
  const input = target instanceof HTMLTextAreaElement && !!target.closest(".terminal-viewport");
  return { spaceId, tabId, element: target, input };
}
