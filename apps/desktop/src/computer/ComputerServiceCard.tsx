import { type Accessor, Text, View } from "nsh";
import { type ComputerSnapshot, SigoComputer } from "sigo-native";

import { describeComputerService, formatStartupFailureHeadline } from "./computer-format.ts";

export interface ComputerServiceCardProps {
  readonly snapshot: Accessor<ComputerSnapshot>;
  readonly theme?: "dark" | "light" | Accessor<"dark" | "light">;
}

/**
 * Native Desktop `This computer` & `Startup` settings surface aligned with
 * `DeskComputerService.dc.html` and `DeskSettingsGeneral.dc.html` (ADR-0087 section 10).
 *
 * Strictly renders acyclic snapshots from `SigoComputer` and dispatches typed intents back to Rust.
 */
export function ComputerServiceCard(props: ComputerServiceCardProps) {
  return (
    <View
      testID="desktop-computer-service"
      class="flex-col gap-3 rounded-lg border border-line-hair bg-surface-card p-4"
    >
      <View testID="desktop-computer-section" class="flex-col gap-2">
        <Text testID="desktop-computer-heading" class="font-semibold text-fg">
          This computer
        </Text>
        {() => {
          const snap = props.snapshot();
          const copy = describeComputerService(snap);
          return (
            <View testID="desktop-computer-status" role="status" class="flex-col gap-2">
              <Text testID="desktop-computer-status-label" class="font-semibold text-fg">
                {copy.label}
              </Text>
              <Text testID="desktop-computer-status-description" class="text-fg-muted">
                {copy.description}
              </Text>

              {snap.servicePhase === "startFailed" && snap.startupFailureCount > 0 ? (
                <View
                  testID="desktop-computer-startup-failure"
                  class="flex-col gap-1 rounded-md bg-surface-group p-2"
                >
                  <Text
                    testID="desktop-computer-failure-headline"
                    class="font-semibold text-danger"
                  >
                    {formatStartupFailureHeadline(snap)}
                  </Text>
                  <Text testID="desktop-computer-failure-message" class="text-fg-muted">
                    {snap.startupFailureMessage}
                  </Text>
                  {snap.startupFailureCode.length > 0 ? (
                    <Text testID="desktop-computer-failure-code" class="text-fg-muted">
                      {snap.startupFailureCode}
                    </Text>
                  ) : null}
                </View>
              ) : null}

              {snap.degradedCount > 0 ? (
                <View
                  testID="desktop-computer-degraded"
                  class="flex-col gap-1 rounded-md bg-surface-group p-2"
                >
                  <Text
                    testID="desktop-computer-degraded-title"
                    class="font-semibold text-status-attention"
                  >
                    Features that need attention
                  </Text>
                  <Text testID="desktop-computer-degraded-summary" class="text-fg-muted">
                    {snap.degradedSummary}
                  </Text>
                </View>
              ) : null}

              {copy.actionLabel ? (
                <View
                  testID="desktop-computer-service-action"
                  role="button"
                  class="rounded-full bg-fill-regular px-3 py-1"
                  onPress={() => {
                    if (copy.actionKind === "goOffline") {
                      void SigoComputer.goOffline();
                    } else if (copy.actionKind === "goOnline") {
                      void SigoComputer.goOnline();
                    } else {
                      void SigoComputer.retry();
                    }
                  }}
                >
                  <Text class="text-fg">{copy.actionLabel}</Text>
                </View>
              ) : null}
            </View>
          );
        }}
      </View>

      <View testID="desktop-startup-section" class="flex-col gap-1">
        <Text class="font-semibold text-fg">Startup</Text>
        <View class="flex-row items-center justify-between gap-2">
          <View class="flex-col">
            <Text class="text-fg">Start in the background at login</Text>
            <Text class="text-fg-muted">
              Keeps this computer online for your phone, with no window open
            </Text>
          </View>
          <View
            testID="desktop-login-item-toggle"
            role="button"
            class="rounded-full bg-fill-regular px-3 py-1"
            onPress={() => {
              void SigoComputer.setOpenAtLogin(!props.snapshot().openAtLogin);
            }}
          >
            <Text class="text-fg">{() => (props.snapshot().openAtLogin ? "On" : "Off")}</Text>
          </View>
        </View>
      </View>
    </View>
  );
}
