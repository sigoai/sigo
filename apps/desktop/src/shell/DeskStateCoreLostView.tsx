import { type Accessor, computed, signal, Text, View } from "nsh";

import { Button, Icon } from "../ui/index.ts";
import { CoreLogDialog, type LoadCoreLog } from "./CoreLogDialog.tsx";

export type CoreLostPhase = "connected" | "grace" | "reconnecting" | "warning";

export interface DeskStateCoreLostViewProps {
  readonly phase: CoreLostPhase | Accessor<CoreLostPhase>;
  readonly socketPath?: string | Accessor<string>;
  readonly retrySummary?: string | Accessor<string>;
  readonly onRetry?: () => void;
  readonly onUseAnotherSocket?: () => void;
  /** Reads the connection log when the footer link opens it. Without it the card has no footer. */
  readonly onLoadCoreLog?: LoadCoreLog;
  /** Starts with the connection log open, for fixtures. */
  readonly defaultLogOpen?: boolean;
}

/**
 * Local core disconnect & recovery card (`DeskStateCoreLost.dc.html`, SIGO-1104).
 *
 * Floats above the dimmed Main Stage pane area while keeping the 44px TitleBar and 264px
 * Sidebar permanently mounted and usable.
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

  // Kept outside the phase branch, so a reconnect does not close a log someone is reading.
  const logOpen = signal(props.defaultLogOpen ?? false);

  return (
    <View
      testID="desk-state-core-lost-root"
      class="w-full items-center px-4 pt-4"
      style={{ pointerEvents: "box-none" }}
    >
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
              class="px-3.5 py-1.5 bg-surface-popover border border-line-hair shadow-md rounded-(--radius-capsule)"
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
            class="w-full max-w-[560px] flex-col gap-3 p-4 bg-surface-float border border-line-hair shadow-lg rounded-(--radius-card) corner-squircle"
          >
            <View class="flex-row items-start gap-3">
              <Icon name="alert-triangle" size="lg" tone="danger" />
              <View class="flex-1 flex-col gap-0.5">
                <Text
                  testID="desktop-core-lost-title"
                  class="text-(--text-body) font-semibold text-fg"
                >
                  Can't reach local core
                </Text>
                <Text
                  testID="desktop-core-lost-socket"
                  class="text-(--text-body-sm) leading-[18px] text-fg-muted"
                >
                  {`${socketPath()} is not responding`}
                </Text>
                {retrySummary().length > 0 ? (
                  <Text class="text-(--text-body-sm) leading-[18px] text-fg-muted">
                    {retrySummary()}
                  </Text>
                ) : null}
                <Text class="text-(--text-body-sm) leading-[18px] text-fg-subtle">
                  Below is the view from before the disconnect; input is disabled.
                </Text>
              </View>
            </View>
            <View class="flex-row items-center gap-2 pl-8">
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
            {props.onLoadCoreLog ? (
              <View
                testID="desktop-core-lost-footer"
                class="flex-row items-start gap-3 pt-3 border-t border-line-hair"
              >
                <Text class="flex-1 text-(--text-body-sm) leading-[18px] text-fg-muted">
                  {
                    "Terminals run inside the core. If the core process itself has stopped, first check in a terminal with "
                  }
                  <Text class="font-mono text-fg">hc ls</Text>
                  {" whether the terminal is still running."}
                </Text>
                <Button
                  testID="desktop-core-lost-view-log"
                  variant="link"
                  size="sm"
                  label="View connection log"
                  onPress={() => logOpen.set(true)}
                />
              </View>
            ) : null}
          </View>
        );
      }}
      {() =>
        logOpen() && props.onLoadCoreLog ? (
          <CoreLogDialog onLoad={props.onLoadCoreLog} onClose={() => logOpen.set(false)} />
        ) : null
      }
    </View>
  );
}
