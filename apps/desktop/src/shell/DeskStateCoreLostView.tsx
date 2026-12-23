import { type Accessor, computed, Text, View } from "nsh";

import { Button, Icon } from "../ui/index.ts";

export type CoreLostPhase = "connected" | "grace" | "reconnecting" | "warning";

export interface DeskStateCoreLostViewProps {
  readonly phase: CoreLostPhase | Accessor<CoreLostPhase>;
  readonly socketPath?: string | Accessor<string>;
  readonly retrySummary?: string | Accessor<string>;
  readonly onRetry?: () => void;
  readonly onUseAnotherSocket?: () => void;
}

/**
 * Local core disconnect & recovery card (`DeskStateCoreLost.dc.html`, SIGO-1104).
 *
 * Floats above the dimmed panes; the sidebar stays mounted and usable.
 */
export function DeskStateCoreLostView(props: DeskStateCoreLostViewProps) {
  const phase = computed<CoreLostPhase>(() =>
    typeof props.phase === "function" ? props.phase() : props.phase,
  );
  const socketPath = computed(() => {
    const raw = typeof props.socketPath === "function" ? props.socketPath() : props.socketPath;
    return raw && raw.length > 0 ? raw : "~/.local/state/herdr/core.sock";
  });
  const retrySummary = computed(() => {
    const raw =
      typeof props.retrySummary === "function" ? props.retrySummary() : props.retrySummary;
    return raw ?? "";
  });

  return (
    <View testID="desk-state-core-lost-root" class="w-full px-4 items-center">
      {() => {
        const current = phase();
        if (current === "connected" || current === "grace") {
          return null;
        }
        if (current === "reconnecting") {
          return (
            <View
              testID="desktop-core-reconnecting"
              role="status"
              accessibilityLabel="Reconnecting to local core"
              class="px-3.5 py-1.5 bg-surface-popover rounded-(--radius-capsule) shadow-md"
            >
              <Text class="text-(--text-body) text-fg-muted">Reconnecting…</Text>
            </View>
          );
        }
        return (
          <View
            testID="desktop-core-lost-warning"
            role="region"
            accessibilityLabel="Can't reach local core"
            class="w-full max-w-[560px] flex-col gap-2 p-4 bg-surface-popover border-[0.5px] border-line-hair rounded-(--radius-card) corner-squircle shadow-md"
          >
            <View class="flex-row items-center gap-2">
              <Icon name="alert-triangle" size="md" tone="danger" />
              <Text
                testID="desktop-core-lost-title"
                class="text-(--text-body) font-semibold text-fg"
              >
                Can't reach local core
              </Text>
            </View>
            <Text testID="desktop-core-lost-socket" class="text-(--text-body-sm) text-fg-muted">
              {`${socketPath()} is not responding`}
            </Text>
            {retrySummary().length > 0 ? (
              <Text class="text-(--text-label) text-fg-subtle">{retrySummary()}</Text>
            ) : null}
            <Text class="text-(--text-body-sm) text-fg-muted">
              Below is the view from before the disconnect; input is disabled.
            </Text>
            <View class="flex-row items-center gap-2 pt-1">
              <Button
                testID="desktop-core-lost-retry"
                variant="primary"
                size="sm"
                label="Retry"
                accessibilityLabel="Retry connecting to local core"
                {...(props.onRetry ? { onPress: props.onRetry } : {})}
              />
              {props.onUseAnotherSocket ? (
                <Button
                  testID="desktop-core-lost-use-socket"
                  variant="secondary"
                  size="sm"
                  label="Use another socket"
                  accessibilityLabel="Use another core socket in Settings"
                  onPress={props.onUseAnotherSocket}
                />
              ) : null}
            </View>
          </View>
        );
      }}
    </View>
  );
}
