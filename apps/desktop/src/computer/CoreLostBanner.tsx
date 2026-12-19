import { type Accessor, computed, Text, View } from "nsh";
import { type ComputerSnapshot, SigoComputer } from "sigo-native";

import { computerVisualTokens } from "./computer-tokens.ts";

export interface CoreLostBannerProps {
  readonly snapshot: Accessor<ComputerSnapshot>;
  readonly theme?: "dark" | "light" | Accessor<"dark" | "light">;
}

/**
 * Native Desktop local core & Host daemon connection banner aligned with
 * `DeskStateCoreLost.dc.html` (`grace`, `reconnecting`, `warning`), slow-directory `syncing`
 * indicator (`DP-002`), and `herdr-core not found` empty state (`DP-013`).
 *
 * Suppressed during planned Host daemon restarts (`DP-023`).
 */
export function CoreLostBanner(props: CoreLostBannerProps) {
  const tokens = computed(() => {
    const scheme = typeof props.theme === "function" ? props.theme() : props.theme;
    return computerVisualTokens(scheme ?? "dark");
  });

  return (
    <View testID="desktop-core-banner-root" class="flex-col gap-2">
      {() => {
        const snap = props.snapshot();
        const t = tokens();
        if (snap.plannedRestartInFlight) {
          return null;
        }
        if (snap.transportBannerVisible) {
          return (
            <View
              testID="desktop-transport-reconnecting"
              role="status"
              class="rounded-md px-3 py-2"
              style={{ backgroundColor: t.surfaceCard, borderColor: t.lineHair, borderWidth: 1 }}
            >
              <Text style={{ color: t.fgMuted }}>Reconnecting…</Text>
            </View>
          );
        }
        if (snap.corePhase === "reconnecting") {
          return (
            <View
              testID="desktop-core-reconnecting"
              role="status"
              class="rounded-md px-3 py-2"
              style={{ backgroundColor: t.surfaceCard, borderColor: t.lineHair, borderWidth: 1 }}
            >
              <Text style={{ color: t.fgMuted }}>Reconnecting…</Text>
            </View>
          );
        }
        if (snap.corePhase === "warning") {
          return (
            <View
              testID="desktop-core-lost-warning"
              role="region"
              class="flex-col gap-2 rounded-md p-3"
              style={{ backgroundColor: t.surfaceCard, borderColor: t.lineHair, borderWidth: 1 }}
            >
              <Text
                testID="desktop-core-lost-title"
                class="font-semibold"
                style={{ color: t.statusAttention }}
              >
                Can't reach local core
              </Text>
              {snap.coreSocket.length > 0 ? (
                <Text testID="desktop-core-lost-socket" style={{ color: t.fgMuted }}>
                  {`${snap.coreSocket} is not responding`}
                </Text>
              ) : null}
              <Text style={{ color: t.fgMuted }}>
                Below is the view from before the disconnect; input is disabled.
              </Text>
              <View class="flex-row gap-2">
                <View
                  testID="desktop-core-lost-retry"
                  role="button"
                  class="rounded-full px-3 py-1"
                  style={{ backgroundColor: t.fillRegular }}
                  onPress={() => {
                    void SigoComputer.retry();
                  }}
                >
                  <Text style={{ color: t.fg }}>Retry</Text>
                </View>
              </View>
            </View>
          );
        }
        if (snap.corePhase === "not_found") {
          return (
            <View
              testID="desktop-core-not-found"
              role="status"
              class="flex-col gap-1 rounded-md p-3"
              style={{ backgroundColor: t.surfaceCard, borderColor: t.lineHair, borderWidth: 1 }}
            >
              <Text class="font-semibold" style={{ color: t.fg }}>
                herdr-core not found
              </Text>
              <Text style={{ color: t.fgMuted }}>
                Start herdr-core to open terminals on this computer.
              </Text>
            </View>
          );
        }
        if (snap.directoryFreshness === "syncing") {
          return (
            <View
              testID="desktop-directory-syncing"
              role="status"
              class="rounded-md px-3 py-1"
              style={{ backgroundColor: t.surfaceCard }}
            >
              <Text style={{ color: t.fgMuted }}>Directory syncing</Text>
            </View>
          );
        }
        return null;
      }}
    </View>
  );
}
