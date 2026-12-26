import { type Accessor, Text, View } from "nsh";
import type { PaneSummarySnapshot, ScratchSnapshot } from "sigo-native";

import {
  type PaneSurfaceHandle,
  TerminalSearchBar,
  TerminalSurface,
} from "../../terminal/index.ts";
import { Button } from "../../ui/index.ts";

export interface ScratchSheetBodyProps {
  readonly display: Accessor<ScratchSnapshot>;
  readonly present: Accessor<boolean>;
  readonly exiting: Accessor<boolean>;
  readonly showTerminal: Accessor<boolean>;
  readonly dimmed: Accessor<boolean>;
  readonly statusCopy: Accessor<string>;
  readonly statusAction: Accessor<string | null>;
  readonly errorNoticeVisible: Accessor<boolean>;
  readonly scratchPane: Accessor<PaneSummarySnapshot | undefined>;
  readonly onSurface: (surface: PaneSurfaceHandle) => void;
  readonly onFocusInput: () => void;
  readonly onFocusTerminal: () => void;
  readonly onRetry: () => void;
  readonly onOpenAsPane: () => void;
  readonly onDismissError: () => void;
}

/** Direct `sigo.pane` Scratch content; waiting/recovery feedback stays inside this body. */
export function ScratchSheetBody(props: ScratchSheetBodyProps) {
  return (
    <View
      testID="scratch-sheet-body"
      role="region"
      accessibilityLabel="Terminal output"
      class="relative flex-1 min-h-0 bg-surface-card overflow-hidden"
      onPress={props.onFocusInput}
    >
      {() => {
        const current = props.display();
        if (props.showTerminal()) {
          return (
            <View class="absolute inset-0 flex-col">
              <TerminalSurface
                paneId={current.paneId}
                mountKey={props.scratchPane()?.mountKey}
                visible={props.present() && props.showTerminal()}
                focused={
                  !props.exiting() &&
                  current.phase === "ready" &&
                  current.focusTarget === "scratch-input"
                }
                backgroundToken={() => "surface-card"}
                onSurface={props.onSurface}
              />
              <TerminalSearchBar pane={props.scratchPane} onFocusTerminal={props.onFocusTerminal} />
            </View>
          );
        }
        if (current.phase === "opening") {
          return (
            <View
              testID="scratch-sheet-status"
              role="status"
              accessibilityLabel="Opening Scratch terminal"
              class="absolute inset-0 items-center justify-center gap-2 px-4"
            >
              <View class="w-[220px] flex-col gap-2">
                <View class="h-[8px] w-[72%] rounded-(--radius-capsule) bg-fill-regular" />
                <View class="h-[8px] w-[54%] rounded-(--radius-capsule) bg-fill-regular" />
                <View class="h-[8px] w-[62%] rounded-(--radius-capsule) bg-fill-regular" />
              </View>
              <Text class="text-(--text-body-sm) text-fg-muted select-none">
                {props.statusCopy()}
              </Text>
            </View>
          );
        }
        return (
          <View
            testID="scratch-sheet-status"
            role={current.phase === "error" ? "alert" : "status"}
            class="absolute inset-0 items-center justify-center gap-3 px-6"
            style={props.dimmed() ? { pointerEvents: "none" } : { pointerEvents: "auto" }}
          >
            <Text class="text-center text-(--text-body-sm) text-fg-muted select-none">
              {props.statusCopy()}
            </Text>
            {() => {
              const action = props.statusAction();
              if (props.dimmed() || action === null) return null;
              return (
                <Button
                  testID="scratch-sheet-status-action"
                  size="sm"
                  variant="secondary"
                  label={action}
                  onPress={props.onRetry}
                />
              );
            }}
          </View>
        );
      }}

      {() => {
        if (!props.errorNoticeVisible()) return null;
        const current = props.display();
        return (
          <View
            testID="scratch-sheet-notice"
            role="alert"
            class="absolute left-3 right-3 bottom-3 flex-row items-center gap-2 rounded-(--radius-row) bg-surface-modal border border-line-overlay px-3 py-2"
            style={{ pointerEvents: "auto" }}
          >
            <Text class="flex-1 text-(--text-body-sm) text-fg-muted select-none">
              {current.error}
            </Text>
            {current.recoveryAction === "retry_open_as_pane" ? (
              <Button
                testID="scratch-sheet-retry"
                size="sm"
                variant="secondary"
                label="Retry"
                onPress={props.onOpenAsPane}
              />
            ) : null}
            <Button
              testID="scratch-sheet-dismiss-error"
              size="sm"
              variant="ghost"
              label="Dismiss"
              onPress={props.onDismissError}
            />
          </View>
        );
      }}
    </View>
  );
}
