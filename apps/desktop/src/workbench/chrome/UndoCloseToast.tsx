import { type Accessor, computed, effect, linkedSignal, Text, untracked, View } from "nsh";
import { type LayoutShellSnapshot, SigoLayout } from "sigo-native";

import { Icon, IconButton } from "../../ui/index.ts";

export interface UndoCloseToastProps {
  readonly layout: Accessor<LayoutShellSnapshot>;
  readonly onUndo?: () => void;
  readonly onDismiss?: () => void;
  /** Called when the notice with `seq` has been shown for its full time. */
  readonly onExpire?: (seq: number) => void;
}

/** A close notice is a hint: `Shift+Cmd+T` keeps working after it goes (decision 0153). */
const CLOSE_NOTICE_MS = 5_000;
/** A restore result says what could not be put back, so it stays longer. */
const RESULT_NOTICE_MS = 8_000;

function noticeDurationMs(variant: string): number {
  return variant === "offer" || variant === "several" ? CLOSE_NOTICE_MS : RESULT_NOTICE_MS;
}

/**
 * Bottom-centered floating Reopen Closed toast matching `MainUndoClose.dc.html`
 * (`offer`, `several`, `fallback`, `partial`, `failed`; `DP-060..062`, `DU-012`).
 *
 * Uses the `src/ui` toast visual tokens (`bg-surface-popover`, `border-line`, squircle card)
 * with an `Undo` action button, `Shift+Cmd+T` shortcut capsule, and dismiss button.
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

  const handleDismiss = () => {
    if (props.onDismiss) {
      props.onDismiss();
      return;
    }
    void SigoLayout.dispatch(JSON.stringify({ type: "dismissUndoToast" })).catch(() => {
      // Non-fatal in standalone fixtures.
    });
  };

  return (
    <View
      testID="workbench-undo-toast-slot"
      class="absolute inset-x-0 bottom-4 items-center"
      style={{ pointerEvents: "box-none" }}
    >
      {() => {
        const current = toastState();
        if (!current.visible) return null;
        const isFailed = current.variant === "failed";
        return (
          <View
            testID="workbench-undo-toast"
            role={isFailed ? "alert" : "status"}
            accessibilityLabel={
              current.detail.length > 0 ? `${current.text}. ${current.detail}` : current.text
            }
            onMouseEnter={() => hovered.set(true)}
            onMouseLeave={() => hovered.set(false)}
            class="flex-row items-center gap-3 px-3.5 py-2.5 bg-surface-popover border border-line rounded-(--radius-card) corner-squircle select-none"
          >
            {isFailed ? <Icon name="alert-circle" size="sm" tone="danger" /> : null}
            <View class="flex-col gap-0.5">
              <Text
                testID="workbench-undo-toast-text"
                class={
                  isFailed
                    ? "text-(--text-body-sm) font-medium text-danger"
                    : "text-(--text-body-sm) font-medium text-fg-on-popover"
                }
              >
                {current.text}
              </Text>
              {current.detail.length > 0 ? (
                <Text
                  testID="workbench-undo-toast-detail"
                  class="text-(--text-label) text-fg-muted"
                >
                  {current.detail}
                </Text>
              ) : null}
            </View>

            <View class="flex-row items-center gap-1.5">
              {current.canUndo ? (
                <View
                  testID="workbench-undo-close-action"
                  role="button"
                  focusable
                  accessibilityLabel="Undo close"
                  class="h-[26px] flex-row items-center gap-1.5 px-2.5 rounded-(--radius-capsule) bg-fill-selected hover:bg-fill-hover cursor-default select-none"
                  onPress={handleUndo}
                >
                  <Text class="text-(--text-body-sm) font-medium text-fg">Undo</Text>
                  <View
                    testID="workbench-undo-shortcut-pill"
                    class="h-[18px] px-1.5 items-center justify-center rounded-(--radius-capsule) bg-fill-regular"
                  >
                    <Text class="text-(--text-caption) text-fg-muted">Shift+Cmd+T</Text>
                  </View>
                </View>
              ) : null}

              <IconButton
                icon="x"
                size="sm"
                variant="ghost"
                accessibilityLabel="Dismiss notification"
                testID="workbench-undo-dismiss"
                onPress={handleDismiss}
              />
            </View>
          </View>
        );
      }}
    </View>
  );
}
