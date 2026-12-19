import {
  type Accessor,
  computed,
  createAnimatedValue,
  effect,
  reduceMotion,
  Text,
  View,
} from "nsh";
import { SigoWebSurface, type WebSurfaceSnapshot } from "sigo-native";

import { WORKBENCH_SPRING, workbenchTokens } from "../workbench/tokens.ts";

export interface ExplainerPeekProps {
  readonly webSurface: Accessor<WebSurfaceSnapshot>;
  readonly theme?: string | Accessor<string>;
  readonly onPin?: () => void;
  readonly onClose?: () => void;
}

/**
 * Floating Explainer Peek overlay rendered above the native terminal pane grid without tearing
 * down or resizing the underlying terminal panes (ADR-0087 §5, `DP-132`).
 *
 * Uses NSH `AnimatedValue` (snapping under `reduceMotion`) so Peek transitions stay off QuickJS.
 */
export function ExplainerPeek(props: ExplainerPeekProps) {
  const tokens = computed(() => {
    const resolvedTheme = typeof props.theme === "function" ? props.theme() : props.theme;
    return workbenchTokens(resolvedTheme ?? props.webSurface().resolvedTheme);
  });
  const opacityAnim = createAnimatedValue(props.webSurface().peekOpen ? 1 : 0);
  let lastOpen = props.webSurface().peekOpen;

  effect(() => {
    const open = props.webSurface().peekOpen;
    if (open === lastOpen) return;
    lastOpen = open;
    const target = open ? 1 : 0;
    if (reduceMotion()) {
      opacityAnim.set(target);
    } else {
      void opacityAnim.spring(target, WORKBENCH_SPRING);
    }
  });

  return (
    <View testID="explainer-peek-slot">
      {() => {
        const snap = props.webSurface();
        if (!snap.peekOpen) return null;
        return (
          <View
            testID="explainer-peek-dialog"
            class="gap-2 p-3"
            style={{
              backgroundColor: tokens().surfaceModal,
              borderColor: tokens().lineHair,
              borderWidth: 1,
              borderRadius: tokens().panelRadius,
              opacity: opacityAnim,
            }}
          >
            <View
              testID="explainer-peek-header"
              class="flex-row items-center justify-between gap-2"
            >
              <View class="flex-row items-center gap-2">
                <Text
                  testID="explainer-peek-title"
                  class="font-semibold"
                  style={{ color: tokens().fg }}
                >
                  {snap.peekTitle || "Explainer"}
                </Text>
                <Text testID="explainer-peek-route" style={{ color: tokens().fgSubtle }}>
                  {snap.peekRoute}
                </Text>
              </View>
              <View class="flex-row items-center gap-2">
                <View
                  testID="explainer-peek-pin"
                  role="button"
                  class="px-2 py-1"
                  style={{
                    backgroundColor: tokens().fillSelected,
                    borderRadius: tokens().rowRadius,
                  }}
                  onPress={() => {
                    if (props.onPin) props.onPin();
                    else void SigoWebSurface.pinExplainerPeek();
                  }}
                >
                  <Text style={{ color: tokens().fg }}>Open as tab</Text>
                </View>
                <View
                  testID="explainer-peek-close"
                  role="button"
                  class="px-2 py-1"
                  onPress={() => {
                    if (props.onClose) {
                      props.onClose();
                    } else {
                      void SigoWebSurface.closeExplainerPeek();
                      void SigoWebSurface.focusPane("");
                    }
                  }}
                >
                  <Text style={{ color: tokens().fgMuted }}>Close peek</Text>
                </View>
              </View>
            </View>
          </View>
        );
      }}
    </View>
  );
}
