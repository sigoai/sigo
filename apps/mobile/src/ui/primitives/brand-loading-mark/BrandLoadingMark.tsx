import { mainMarkDots, MARK_CENTER } from "@sigo/brand";
import { BRAND_LOADING } from "@sigo/design-tokens";
import { useEffect, useState } from "react";
import { AccessibilityInfo, View } from "react-native";
import Animated, { css } from "react-native-reanimated";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { motionDurations, motionEasings } from "../../foundation/motionTokens.ts";

const DIM = { opacity: 0.25, transform: [{ scale: 0.12 }] };
const LIT = { opacity: 1, transform: [{ scale: 1 }] };
const WAVE = css.keyframes({ from: DIM, "28%": LIT, "72%": LIT, to: DIM });
const DOTS = mainMarkDots();
const ANIMATION = {
  animationName: WAVE,
  animationDuration: motionDurations.brandLoading,
  animationTimingFunction: motionEasings.brandLoading,
  animationIterationCount: "infinite",
  animationFillMode: "backwards",
} as const;

export function BrandLoadingMark({
  size,
  active = true,
}: {
  size: "centered" | "inline";
  active?: boolean;
}) {
  const [reduceMotion, setReduceMotion] = useState(true);
  useEffect(() => {
    let queryCurrent = true;
    const subscription = AccessibilityInfo.addEventListener("reduceMotionChanged", (enabled) => {
      queryCurrent = false;
      setReduceMotion(enabled);
    });
    void AccessibilityInfo.isReduceMotionEnabled().then(
      (enabled) => {
        if (queryCurrent) setReduceMotion(enabled);
      },
      () => undefined,
    );
    return () => {
      queryCurrent = false;
      subscription.remove();
    };
  }, []);
  const { fg } = useThemeColors();
  const width = size === "centered" ? BRAND_LOADING.centeredSize : BRAND_LOADING.inlineSize;
  const unit = width / (2 * MARK_CENTER);
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
      style={{ width, height: width }}
    >
      {DOTS.map(({ x, y, r, distanceToS }) => (
        <Animated.View
          key={`${x}:${y}`}
          style={[
            {
              position: "absolute",
              left: (x - r) * unit,
              top: (y - r) * unit,
              width: 2 * r * unit,
              height: 2 * r * unit,
              borderRadius: r * unit,
              backgroundColor: fg,
            },
            active &&
              !reduceMotion && {
                ...ANIMATION,
                animationDelay:
                  Math.round((distanceToS * BRAND_LOADING.staggerMsPerUnit) / 10) * 10,
              },
          ]}
        />
      ))}
    </View>
  );
}
