import { type Accessor, computed, Text, View } from "nsh";
import { type ComputerSnapshot, SigoComputer } from "sigo-native";

import {
  computerVisualTokens,
  describeComputerService,
  formatStartupFailureHeadline,
} from "./computer-tokens.ts";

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
  const tokens = computed(() => {
    const scheme = typeof props.theme === "function" ? props.theme() : props.theme;
    return computerVisualTokens(scheme ?? "dark");
  });

  return (
    <View
      testID="desktop-computer-service"
      class="flex-col gap-3 rounded-lg p-4"
      style={{
        backgroundColor: tokens().surfaceCard,
        borderColor: tokens().lineHair,
        borderWidth: 1,
      }}
    >
      <View testID="desktop-computer-section" class="flex-col gap-2">
        <Text
          testID="desktop-computer-heading"
          class="font-semibold"
          style={{ color: tokens().fg }}
        >
          This computer
        </Text>
        {() => {
          const snap = props.snapshot();
          const copy = describeComputerService(snap);
          const t = tokens();
          return (
            <View testID="desktop-computer-status" role="status" class="flex-col gap-2">
              <Text
                testID="desktop-computer-status-label"
                class="font-semibold"
                style={{ color: t.fg }}
              >
                {copy.label}
              </Text>
              <Text testID="desktop-computer-status-description" style={{ color: t.fgMuted }}>
                {copy.description}
              </Text>

              {snap.servicePhase === "startFailed" && snap.startupFailureCount > 0 ? (
                <View
                  testID="desktop-computer-startup-failure"
                  class="flex-col gap-1 rounded-md p-2"
                  style={{ backgroundColor: t.surfaceGroup }}
                >
                  <Text
                    testID="desktop-computer-failure-headline"
                    class="font-semibold"
                    style={{ color: t.danger }}
                  >
                    {formatStartupFailureHeadline(snap)}
                  </Text>
                  <Text testID="desktop-computer-failure-message" style={{ color: t.fgMuted }}>
                    {snap.startupFailureMessage}
                  </Text>
                  {snap.startupFailureCode.length > 0 ? (
                    <Text testID="desktop-computer-failure-code" style={{ color: t.fgMuted }}>
                      {snap.startupFailureCode}
                    </Text>
                  ) : null}
                </View>
              ) : null}

              {snap.degradedCount > 0 ? (
                <View
                  testID="desktop-computer-degraded"
                  class="flex-col gap-1 rounded-md p-2"
                  style={{ backgroundColor: t.surfaceGroup }}
                >
                  <Text
                    testID="desktop-computer-degraded-title"
                    class="font-semibold"
                    style={{ color: t.statusAttention }}
                  >
                    Features that need attention
                  </Text>
                  <Text testID="desktop-computer-degraded-summary" style={{ color: t.fgMuted }}>
                    {snap.degradedSummary}
                  </Text>
                </View>
              ) : null}

              {copy.actionLabel ? (
                <View
                  testID="desktop-computer-service-action"
                  role="button"
                  class="rounded-full px-3 py-1"
                  style={{ backgroundColor: t.fillRegular }}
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
                  <Text style={{ color: t.fg }}>{copy.actionLabel}</Text>
                </View>
              ) : null}
            </View>
          );
        }}
      </View>

      <View testID="desktop-startup-section" class="flex-col gap-1">
        <Text class="font-semibold" style={{ color: tokens().fg }}>
          Startup
        </Text>
        <View class="flex-row items-center justify-between gap-2">
          <View class="flex-col">
            <Text style={{ color: tokens().fg }}>Start in the background at login</Text>
            <Text style={{ color: tokens().fgMuted }}>
              Keeps this computer online for your phone, with no window open
            </Text>
          </View>
          <View
            testID="desktop-login-item-toggle"
            role="button"
            class="rounded-full px-3 py-1"
            style={{ backgroundColor: tokens().fillRegular }}
            onPress={() => {
              void SigoComputer.setOpenAtLogin(!props.snapshot().openAtLogin);
            }}
          >
            <Text style={{ color: tokens().fg }}>
              {() => (props.snapshot().openAtLogin ? "On" : "Off")}
            </Text>
          </View>
        </View>
      </View>
    </View>
  );
}
