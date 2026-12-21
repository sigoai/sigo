import { type Accessor, Text, View } from "nsh";
import { type ScratchSnapshot, SigoScratch } from "sigo-native";

import { Button, Icon } from "../../ui/index.ts";

export interface ScratchRecoveryNoticeProps {
  readonly scratch: Accessor<ScratchSnapshot>;
}

/**
 * Persistent actionable recovery banner for `Open as pane` layout failures (`SIGO-1191`).
 * Keeps the current Workspace page, Scratch sheet, session, and output intact while offering
 * Retry and Dismiss without relying on a transient toast.
 */
export function ScratchRecoveryNotice(props: ScratchRecoveryNoticeProps) {
  return (
    <View
      class="absolute left-0 right-0 top-[56px] items-center"
      style={{ pointerEvents: "box-none" }}
    >
      {() => {
        const current = props.scratch();
        if (
          !current.open ||
          current.phase !== "ready" ||
          current.error.length === 0 ||
          current.recoveryAction !== "retry_open_as_pane"
        ) {
          return null;
        }
        return (
          <View
            testID="scratch-recovery-notice"
            role="alert"
            class="w-[560px] max-w-[90%] flex-row items-center gap-2 rounded-(--radius-card) bg-surface-modal border border-line-overlay px-3 py-2"
          >
            <Icon name="alert-circle" size="sm" tone="danger" />
            <Text class="flex-1 text-(--text-body-sm) text-fg-muted">{current.error}</Text>
            <Button
              size="sm"
              variant="secondary"
              label="Retry"
              testID="scratch-recovery-retry"
              disabled={current.openAsPaneBusy}
              onPress={() => {
                void SigoScratch.openAsPane().catch(() => {
                  // Failure stays on the Scratch snapshot for the banner to surface.
                });
              }}
            />
            <Button
              size="sm"
              variant="secondary"
              label="Dismiss"
              testID="scratch-recovery-dismiss"
              onPress={() => {
                void SigoScratch.dismissError();
              }}
            />
          </View>
        );
      }}
    </View>
  );
}
