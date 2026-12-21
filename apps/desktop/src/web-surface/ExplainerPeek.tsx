import {
  type Accessor,
  cleanup,
  computed,
  createAnimatedValue,
  effect,
  keymap,
  reduceMotion,
  Text,
  View,
} from "nsh";
import { SigoWebSurface, type WebSurfaceSnapshot } from "sigo-native";

import { Icon, IconButton } from "../ui/index.ts";
import { WORKBENCH_SPRING } from "../workbench/workbench-motion.ts";

export interface ExplainerPeekProps {
  readonly webSurface: Accessor<WebSurfaceSnapshot>;
  readonly theme?: string | Accessor<string>;
  readonly sidebarCollapsed?: Accessor<boolean>;
  readonly rightRailInlineWidth?: Accessor<number>;
  readonly onPin?: () => void;
  readonly onClose?: () => void;
}

/**
 * Floating Explainer Peek overlay rendered above the native terminal pane grid without tearing
 * down or resizing the underlying terminal panes (ADR-0087 §5, `DP-132`, `DU-012`).
 *
 * Uses NSH `AnimatedValue` (snapping under `reduceMotion`) so Peek transitions stay off QuickJS.
 */
export function ExplainerPeek(props: ExplainerPeekProps) {
  const opacityAnim = createAnimatedValue(props.webSurface().presentation.kind === "peek" ? 1 : 0);
  let lastOpen = props.webSurface().presentation.kind === "peek";

  effect(() => {
    const open = props.webSurface().presentation.kind === "peek";
    if (open === lastOpen) return;
    lastOpen = open;
    const target = open ? 1 : 0;
    if (reduceMotion()) {
      opacityAnim.set(target);
    } else {
      void opacityAnim.spring(target, WORKBENCH_SPRING);
    }
  });

  const handlePin = () => {
    if (props.onPin) {
      props.onPin();
      return;
    }
    void SigoWebSurface.pinExplainerPeek().catch(() => {
      // Non-fatal in standalone fixtures.
    });
  };

  const handleClose = () => {
    if (props.onClose) {
      props.onClose();
      return;
    }
    void SigoWebSurface.closeExplainerPeek().catch(() => {
      // Non-fatal in standalone fixtures.
    });
    void SigoWebSurface.focusPane("").catch(() => {
      // Non-fatal in standalone fixtures.
    });
  };

  // Close Explainer Peek on Escape while open.
  effect(() => {
    if (!(props.webSurface().presentation.kind === "peek")) return;
    try {
      const unbind = keymap.bind("escape", handleClose, {
        when: "always",
        repeat: false,
        overFocused: true,
      });
      cleanup(() => unbind());
    } catch {
      // Non-fatal in headless test environments.
    }
  });

  const insetClass = computed(() =>
    props.sidebarCollapsed?.()
      ? "absolute top-[48px] bottom-[6px] left-[6px]"
      : "absolute top-[48px] bottom-[6px] left-[270px]",
  );

  return (
    <View
      testID="explainer-peek-slot"
      class="absolute inset-0"
      style={{ pointerEvents: "box-none" }}
    >
      {() => {
        const snap = props.webSurface();
        if (snap.presentation.kind !== "peek") return null;
        return (
          <View
            testID="explainer-peek-dialog"
            role="dialog"
            accessibilityLabel={`${snap.peekTitle || "Explainer"} peek`}
            class={`${insetClass()} flex-col border border-line-overlay rounded-(--radius-card) corner-squircle overflow-hidden`}
            style={{
              opacity: opacityAnim,
              pointerEvents: "box-none",
              right: 6 + (props.rightRailInlineWidth?.() ?? 0),
            }}
          >
            <View
              testID="explainer-peek-header"
              class="h-[40px] flex-row items-center gap-2 pl-3.5 pr-2 border-b border-line-hair bg-surface-modal"
            >
              <Icon name="book-open" size="sm" tone="muted" />
              <Text
                testID="explainer-peek-title"
                class="text-(--text-body) font-semibold text-fg select-none truncate"
              >
                {snap.peekTitle || "Explainer"}
              </Text>
              {snap.peekRoute.length > 0 ? (
                <Text
                  testID="explainer-peek-route"
                  class="min-w-0 flex-1 text-(--text-label) text-fg-subtle select-none truncate"
                >
                  {snap.peekRoute}
                </Text>
              ) : (
                <View class="flex-1" />
              )}

              <View
                testID="explainer-peek-pin"
                role="button"
                focusable
                class="h-[28px] shrink-0 flex-row items-center gap-1.5 px-3 rounded-(--radius-capsule) bg-fill-regular hover:bg-fill-hover cursor-default select-none"
                onPress={handlePin}
              >
                <Text class="text-(--text-body-sm) font-medium text-fg">Open as tab</Text>
              </View>

              <IconButton
                icon="x"
                size="md"
                variant="ghost"
                accessibilityLabel="Close peek"
                testID="explainer-peek-close"
                onPress={handleClose}
              />
            </View>
          </View>
        );
      }}
    </View>
  );
}
