import { type Accessor, computed, effect, linkedSignal, untracked } from "nsh";
import { type LayoutShellSnapshot, SigoLayout } from "sigo-native";

import { Notice } from "../../ui/index.ts";

export interface UndoCloseToastProps {
  readonly layout: Accessor<LayoutShellSnapshot>;
  readonly onUndo?: () => void;
  /** Called when the notice with `seq` has been shown for its full time. */
  readonly onExpire?: (seq: number) => void;
}

/** While it shows, a close can be undone. Its programs end when it goes (decision 0184). */
const CLOSE_NOTICE_MS = 5_000;
/** A restore result says what could not be put back, so it stays longer. */
const RESULT_NOTICE_MS = 8_000;

const CLOSE_VARIANTS: ReadonlySet<string> = new Set(["offer", "several", "space"]);

function noticeDurationMs(variant: string): number {
  return CLOSE_VARIANTS.has(variant) ? CLOSE_NOTICE_MS : RESULT_NOTICE_MS;
}

/**
 * What was just closed or opened again, with `Undo` (`MainUndoClose.dc.html` `offer`, `several`,
 * `space`, `fallback`, `partial`, `failed`, `stuck`; `DP-060..062`, `DU-012`).
 *
 * It hides itself after 5 seconds (8 for results), paused while hovered. The close button does the
 * same at once, so the programs end then (decision 0223).
 */
export function UndoCloseToast(props: UndoCloseToastProps) {
  const toastState = computed(() => props.layout().undoToast);
  // Keyed on `seq` alone: layout publishes for unrelated changes must not restart the timer.
  const shownSeq = computed(() => (toastState().visible ? toastState().seq : null));
  // Starts unhovered for every new notice: one that went away under the pointer never heard
  // `onMouseLeave`, and must not keep the next notice on screen.
  const hovered = linkedSignal(() => {
    shownSeq();
    return false;
  });

  const expire = (seq: number) => {
    if (props.onExpire) {
      props.onExpire(seq);
      return;
    }
    void SigoLayout.dispatch({ type: "dismissUndoToast", seq }).catch(() => {
      // Non-fatal in standalone fixtures.
    });
  };

  // The timer pauses while the pointer is on the notice and starts over when it leaves.
  effect(() => {
    const seq = shownSeq();
    if (seq === null || hovered()) return;
    const ms = noticeDurationMs(untracked(() => toastState().variant));
    const timer = setTimeout(() => expire(seq), ms);
    return () => clearTimeout(timer);
  });

  const handleUndo = () => {
    if (props.onUndo) {
      props.onUndo();
      return;
    }
    void SigoLayout.dispatch({ type: "reopenClosed" }).catch(() => {
      // Non-fatal in standalone fixtures.
    });
  };

  return (
    <>
      {() => {
        const current = toastState();
        if (!current.visible) return null;
        return (
          <Notice
            testID="workbench-undo-toast"
            text={current.text}
            detail={current.detail}
            failed={current.variant === "failed" || current.variant === "stuck"}
            onHover={(over) => hovered.set(over)}
            onClose={() => expire(current.seq)}
            action={
              current.canUndo
                ? {
                    label: "Undo",
                    keys: "⇧⌘T",
                    accessibilityLabel: "Undo close",
                    testID: "workbench-undo-close-action",
                    onPress: handleUndo,
                  }
                : undefined
            }
          />
        );
      }}
    </>
  );
}
