import { type Accessor, computed, Text, View } from "nsh";
import { type LayoutShellSnapshot, SigoLayout } from "sigo-native";

import { workbenchTokens } from "../tokens.ts";

export interface UndoCloseToastProps {
  readonly layout: Accessor<LayoutShellSnapshot>;
}

/**
 * Single-step Reopen Closed toast matching `MainUndoClose.dc.html` (`offer`, `several`,
 * `fallback`, `partial`, `failed`).
 */
export function UndoCloseToast(props: UndoCloseToastProps) {
  const toast = computed(() => props.layout().undoToast);
  const tokens = computed(() => workbenchTokens(props.layout().theme));

  return (
    <View testID="workbench-undo-toast-slot">
      {() => {
        const current = toast();
        if (!current.visible) return null;
        return (
          <View
            testID="workbench-undo-toast"
            class="flex-row items-center justify-between gap-3 px-3 py-2"
            style={{
              backgroundColor: tokens().surfacePopover,
              borderColor: tokens().lineHair,
              borderWidth: 1,
              borderRadius: tokens().rowRadius,
            }}
          >
            <View class="gap-0.5">
              <Text testID="workbench-undo-toast-text" style={{ color: tokens().fg }}>
                {current.text}
              </Text>
              {current.detail.length > 0 ? (
                <Text testID="workbench-undo-toast-detail" style={{ color: tokens().fgMuted }}>
                  {current.detail}
                </Text>
              ) : null}
            </View>
            <View class="flex-row items-center gap-2">
              {current.canUndo ? (
                <View
                  testID="workbench-undo-close-action"
                  role="button"
                  class="px-2 py-1"
                  style={{
                    backgroundColor: tokens().fillSelected,
                    borderRadius: tokens().rowRadius,
                  }}
                  onPress={() => {
                    void SigoLayout.dispatch(JSON.stringify({ type: "reopenClosed" }));
                  }}
                >
                  <Text style={{ color: tokens().fg }}>Undo</Text>
                </View>
              ) : null}
              <View
                testID="workbench-undo-dismiss"
                role="button"
                class="px-2 py-1"
                onPress={() => {
                  void SigoLayout.dispatch(JSON.stringify({ type: "dismissUndoToast" }));
                }}
              >
                <Text style={{ color: tokens().fgMuted }}>Dismiss</Text>
              </View>
            </View>
          </View>
        );
      }}
    </View>
  );
}
