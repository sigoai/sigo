import { type Accessor, computed, signal, Text, View } from "nsh";
import { type LayoutShellSnapshot, SigoLayout } from "sigo-native";

import { Button, Icon } from "../../ui/index.ts";

type RecoveryAction = "copyPendingInput" | "discardPendingInput";
type ResolveRecovery = (action: RecoveryAction, recoveryId: string) => Promise<unknown>;

const resolveRecovery: ResolveRecovery = (type, recoveryId) =>
  SigoLayout.dispatch(JSON.stringify({ type, recoveryId }));

interface PendingInputRecoveryProps {
  readonly layout: Accessor<LayoutShellSnapshot>;
  readonly onResolve?: ResolveRecovery;
}

export function PendingInputRecovery(props: PendingInputRecoveryProps) {
  const ids = computed(() => props.layout().pendingInputRecoveryIds ?? []);
  return (
    <Each of={ids().slice(0, 1)} key={(id) => id}>
      {(id) => {
        const busy = signal(false);
        const error = signal("");
        const resolve = async (action: RecoveryAction) => {
          if (busy()) return;
          busy.set(true);
          error.set("");
          try {
            await (props.onResolve ?? resolveRecovery)(action, id());
          } catch {
            error.set(
              action === "copyPendingInput"
                ? "Could not copy. Try copying again."
                : "Could not discard. Try discarding again.",
            );
          } finally {
            busy.set(false);
          }
        };

        return (
          <View
            testID="workbench-pending-input-recovery"
            class="flex-row items-center gap-2.5 px-3 py-2.5 bg-surface-popover border border-line rounded-(--radius-card) corner-squircle select-none"
          >
            <Icon name="alert-triangle" size="md" tone="attention" />
            <View class="flex-col gap-0.5">
              <Text role="status" class="text-(--text-body-sm) text-fg-on-popover font-medium">
                {() =>
                  ids().length > 1
                    ? `Terminal input was not sent (${ids().length} items)`
                    : "Terminal input was not sent"
                }
              </Text>
              {() =>
                error() ? (
                  <Text role="alert" class="text-(--text-label) text-danger">
                    {error()}
                  </Text>
                ) : null
              }
            </View>
            <Button
              variant="secondary"
              size="sm"
              label="Copy unsent text"
              testID="workbench-copy-pending-input"
              disabled={busy()}
              onPress={() => void resolve("copyPendingInput")}
            />
            <Button
              variant="ghost"
              size="sm"
              label="Discard"
              accessibilityLabel="Discard unsent text"
              testID="workbench-discard-pending-input"
              disabled={busy()}
              onPress={() => void resolve("discardPendingInput")}
            />
          </View>
        );
      }}
    </Each>
  );
}
