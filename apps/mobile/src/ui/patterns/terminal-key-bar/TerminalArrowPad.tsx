// Arrow pad of the terminal key bar (IOSTerminal board, decision 0200): four large keys in a bubble that points at the
// key that opened it. It stays open so a menu can be walked through, and closes on a tap anywhere else. The host lays it
// over the whole terminal page; it is not a modal, which would take the keyboard down with it.
import { useState } from "react";
import { Pressable, View } from "react-native";
import Animated, { FadeIn, FadeOut } from "react-native-reanimated";

import { useElevations } from "../../../platform/theme/elevation.ts";
import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import type { IconName } from "../../foundation/iconName.ts";
import { motionDurations } from "../../foundation/motionTokens.ts";
import { Icon } from "../../primitives/icon/Icon.tsx";
import type { TerminalArrowDirection } from "./terminalKeys.ts";
import { useKeyRepeat } from "./useKeyRepeat.ts";

const WIDTH = 244;
const MARGIN = 20;
const TAIL = 16;
const FADE_IN = FadeIn.duration(motionDurations.terminalInput);
const FADE_OUT = FadeOut.duration(motionDurations.terminalInput);

const KEYS: Record<TerminalArrowDirection, { label: string; icon: IconName }> = {
  up: { label: "Up arrow", icon: "chevron-up" },
  left: { label: "Left arrow", icon: "chevron-back" },
  down: { label: "Down arrow", icon: "chevron-down" },
  right: { label: "Right arrow", icon: "chevron-forward" },
};

/** Left edge of the bubble: centered on its anchor, kept inside the page. */
export function arrowPadLeft(anchorX: number, pageWidth: number): number {
  return Math.max(MARGIN, Math.min(anchorX - WIDTH / 2, pageWidth - WIDTH - MARGIN));
}

export function TerminalArrowPad({
  anchorX,
  bottom,
  onArrow,
  onClose,
  testID = "terminal-arrow-pad",
}: {
  /** Center of the key that opened it, from the page's left edge. */
  readonly anchorX: number;
  /** Distance from the page's bottom edge to the top of the key bar. */
  readonly bottom: number;
  readonly onArrow: (direction: TerminalArrowDirection) => void;
  readonly onClose: () => void;
  readonly testID?: string;
}) {
  const colors = useThemeColors();
  const elevation = useElevations().overlay;
  const shadow = elevation ? { boxShadow: elevation } : undefined;
  const repeat = useKeyRepeat();
  const [pageWidth, setPageWidth] = useState(0);
  const left = arrowPadLeft(anchorX, pageWidth);
  const key = (direction: TerminalArrowDirection) => (
    <Pressable
      testID={`${testID}-${direction}`}
      accessibilityRole="button"
      accessibilityLabel={KEYS[direction].label}
      onPress={() => onArrow(direction)}
      delayLongPress={350}
      onLongPress={() => repeat.start(() => onArrow(direction))}
      onPressOut={repeat.stop}
      className="h-[54px] w-[70px] items-center justify-center rounded-full bg-accent-dim active:opacity-60"
    >
      <Icon accessible={false} name={KEYS[direction].icon} size={18} color={colors.accent} />
    </Pressable>
  );
  return (
    <View
      testID={testID}
      onLayout={({ nativeEvent }) => setPageWidth(nativeEvent.layout.width)}
      className="absolute inset-0"
    >
      <Pressable
        testID={`${testID}-dismiss`}
        accessibilityRole="button"
        accessibilityLabel="Close arrow keys"
        onPress={onClose}
        className="absolute inset-0"
      />
      {pageWidth > 0 && (
        <Animated.View
          entering={FADE_IN}
          exiting={FADE_OUT}
          className="absolute"
          style={{ left, bottom: bottom + TAIL / 2, width: WIDTH }}
        >
          <View
            pointerEvents="none"
            className="absolute rotate-45 rounded-[3px] bg-surface-float"
            style={{
              width: TAIL,
              height: TAIL,
              bottom: -TAIL / 2 + 1,
              left: anchorX - left - TAIL / 2,
              ...shadow,
            }}
          />
          <View
            accessibilityRole="toolbar"
            accessibilityLabel="Arrow keys"
            className="gap-[6px] rounded-[28px] bg-surface-float p-[11px]"
            style={shadow}
          >
            <View className="items-center">{key("up")}</View>
            <View className="flex-row justify-between">
              {key("left")}
              {key("down")}
              {key("right")}
            </View>
          </View>
        </Animated.View>
      )}
    </View>
  );
}
