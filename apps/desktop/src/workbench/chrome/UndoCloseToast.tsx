import { type Accessor, computed, Text, View } from "nsh";
import { type LayoutShellSnapshot, SigoLayout } from "sigo-native";

import { Icon, IconButton } from "../../ui/index.ts";

export interface UndoCloseToastProps {
  readonly layout: Accessor<LayoutShellSnapshot>;
  readonly onUndo?: () => void;
  readonly onDismiss?: () => void;
}

/**
 * Bottom-centered floating Reopen Closed toast matching `MainUndoClose.dc.html`
 * (`offer`, `several`, `fallback`, `partial`, `failed`; `DP-060..062`, `DU-012`).
 *
 * Uses the `src/ui` toast visual tokens (`bg-surface-popover`, `border-line`, squircle card)
 * with an `Undo` action button, `Shift+Cmd+T` shortcut capsule, and dismiss button.
 */
export function UndoCloseToast(props: UndoCloseToastProps) {
  const toastState = computed(() => props.layout().undoToast);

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
