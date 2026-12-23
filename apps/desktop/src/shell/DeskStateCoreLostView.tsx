import { type Accessor, cleanup, computed, effect, signal, Text, View } from "nsh";

import { Button, StatusIndicator } from "../ui/index.ts";
import { formatLostAge } from "./core-log-format.ts";
import { CoreLogDialog, type LoadCoreLog } from "./CoreLogDialog.tsx";

export type CoreLostPhase = "connected" | "grace" | "reconnecting" | "warning";

export interface DeskStateCoreLostViewProps {
  readonly phase: CoreLostPhase | Accessor<CoreLostPhase>;
  readonly onReconnect: () => void;
  /** Reads the connection log each time `View connection log` opens it. */
  readonly onLoadCoreLog: LoadCoreLog;
  /** Starts with the connection log open, for fixtures. */
  readonly defaultLogOpen?: boolean;
}

const AGE_TICK_MS = 30_000;

function nowMs(): number {
  return Date.now();
}

/**
 * The one notice of the window while this computer's terminals do not answer
 * (`DeskStateCoreLost.dc.html`, rule M8). It floats over the dimmed panes; the sidebar stays usable.
 */
export function DeskStateCoreLostView(props: DeskStateCoreLostViewProps) {
  const phase = computed<CoreLostPhase>(() =>
    typeof props.phase === "function" ? props.phase() : props.phase,
  );
  const lost = computed(() => phase() !== "connected");
  // How long the panes have been standing still.
  const lostForMs = signal(0);
  effect(() => {
    if (!lost()) return;
    const since = nowMs();
    lostForMs.set(0);
    const timer = setInterval(() => lostForMs.set(nowMs() - since), AGE_TICK_MS);
    cleanup(() => clearInterval(timer));
  });
  // Kept outside the phase branch, so a reconnect does not close a log someone is reading.
  const logOpen = signal(props.defaultLogOpen ?? false);

  return (
    <View
      testID="desk-state-core-lost-root"
      class="w-full items-center px-4"
      style={{ pointerEvents: "box-none" }}
    >
      {() => {
        const current = phase();
        if (current === "connected" || current === "grace") return null;
        const warning = current === "warning";
        return (
          <View
            testID={warning ? "desktop-core-lost-warning" : "desktop-core-reconnecting"}
            role={warning ? "alert" : "status"}
            class={`max-w-[560px] min-h-[44px] flex-row items-center gap-3 py-2 pl-4 ${warning ? "pr-2" : "pr-4"} bg-surface-popover border border-line-overlay rounded-(--radius-card) corner-squircle shadow-lg`}
          >
            {warning ? null : <StatusIndicator state="In progress" />}
            <View class="shrink flex-col gap-px">
              <Text class="text-(--text-body) leading-[20px] font-medium text-fg-on-popover">
                {warning ? "Your terminals do not answer" : "Reconnecting to your terminals…"}
              </Text>
              {warning ? (
                <Text class="text-(--text-label) leading-[16px] text-fg-muted">
                  {() =>
                    `Your agents may still be running. What you see is from ${formatLostAge(lostForMs())}.`
                  }
                </Text>
              ) : null}
            </View>
            {warning ? (
              <View class="shrink-0 flex-row items-center gap-3">
                <Button
                  testID="desktop-core-lost-view-log"
                  variant="link"
                  size="sm"
                  label="View connection log"
                  onPress={() => logOpen.set(true)}
                />
                <Button
                  testID="desktop-core-lost-reconnect"
                  variant="secondary"
                  size="sm"
                  class="rounded-(--radius-capsule)"
                  label="Reconnect"
                  onPress={() => props.onReconnect()}
                />
              </View>
            ) : null}
          </View>
        );
      }}
      {() =>
        logOpen() ? (
          <CoreLogDialog onLoad={props.onLoadCoreLog} onClose={() => logOpen.set(false)} />
        ) : null
      }
    </View>
  );
}
