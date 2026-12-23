import { type Accessor, computed, effect, linkedSignal, untracked } from "nsh";
import { type LayoutShellSnapshot, SigoLayout } from "sigo-native";

import { endQuestion } from "../../sidebar/end-questions.ts";
import { endTerminals } from "../../sidebar/sidebar-actions.ts";
import { askOnce, Notice } from "../../ui/index.ts";

export interface UndoCloseToastProps {
  readonly layout: Accessor<LayoutShellSnapshot>;
  readonly onUndo?: () => void;
  /** Called when the notice with `seq` has been shown for its full time. */
  readonly onExpire?: (seq: number) => void;
}

/** A close notice is a hint: `Shift+Cmd+T` keeps working after it goes (decision 0153). */
const CLOSE_NOTICE_MS = 5_000;
/** A restore result says what could not be put back, so it stays longer. */
const RESULT_NOTICE_MS = 8_000;

const CLOSE_VARIANTS: ReadonlySet<string> = new Set(["offer", "several", "space"]);

function noticeDurationMs(variant: string): number {
  return CLOSE_VARIANTS.has(variant) ? CLOSE_NOTICE_MS : RESULT_NOTICE_MS;
}

/**
 * What was just closed or opened again, with `Undo` (`MainUndoClose.dc.html` `offer`, `several`,
 * `space`, `fallback`, `partial`, `failed`; `DP-060..062`, `DU-012`).
 *
 * It hides itself after 5 seconds (8 for restore results), paused while hovered.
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
    void SigoLayout.dispatch(JSON.stringify({ type: "dismissUndoToast", seq })).catch(() => {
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
    void SigoLayout.dispatch(JSON.stringify({ type: "reopenClosed" })).catch(() => {
      // Non-fatal in standalone fixtures.
    });
  };

  const askToEnd = () => {
    const { environmentId, coreId, undoToast } = props.layout();
    const { terminalIds, seq, detail } = undoToast;
    const count = terminalIds.length;
    // The notice counts only the agents when there are others too, and those end as well.
    const noun = detail.startsWith(`${count} agent`) ? "agent" : "terminal";
    askOnce(
      endQuestion({ noun, count }, async () => {
        await endTerminals(
          terminalIds.map((terminalId) => ({ environmentId, coreId, terminalId })),
        );
        expire(seq);
      }),
    );
  };

  return (
    <>
      {() => {
        const current = toastState();
        if (!current.visible) return null;
        // A closed Space has room for both sentences beside its two buttons.
        const oneLine = current.variant === "space";
        return (
          <Notice
            testID="workbench-undo-toast"
            text={oneLine ? `${current.text} ${current.detail}` : current.text}
            detail={oneLine ? "" : current.detail}
            failed={current.variant === "failed"}
            onHover={(over) => hovered.set(over)}
            other={
              oneLine && current.terminalIds.length > 0
                ? {
                    label: current.terminalIds.length === 1 ? "End it…" : "End them…",
                    testID: "workbench-end-closed",
                    onPress: askToEnd,
                  }
                : undefined
            }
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
