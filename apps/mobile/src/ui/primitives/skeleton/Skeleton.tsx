// Skeleton block: zero new dependencies, pulse uses Reanimated 4 native CSS animation.
// Skeletons here preserve the ready-state layout rather than shimmering; callers align each block to the ready layout.
import { createContext, use, type ReactNode } from "react";
import { Text } from "react-native";
import Animated, { css, useReducedMotion } from "react-native-reanimated";

import { motionDurations, motionEasings } from "../../foundation/motionTokens.ts";

const PULSE_KEYFRAMES = css.keyframes({
  from: { opacity: 1 },
  "50%": { opacity: 0.5 },
  to: { opacity: 1 },
});

const PULSE_STYLE = {
  animationName: PULSE_KEYFRAMES,
  animationDuration: motionDurations.skeletonPulse,
  animationTimingFunction: motionEasings.skeletonPulse,
  animationIterationCount: "infinite",
} as const;

/** When an outer SkeletonBlocks drives the pulse centrally, inner Skeletons do not start separate animations. */
const PulseOwnedByBlocksContext = createContext(false);

function usePulseStyle(allowed: boolean) {
  const reduceMotion = useReducedMotion();
  return allowed && !reduceMotion ? PULSE_STYLE : undefined;
}

/**
 * Skeleton container: hides the whole block from screen readers and drives a unified pulse. Only place Skeleton blocks inside.
 * Accessibility hiding is placed on the inner View; attaching it on the root on iOS swallows outer progress bar labels.
 */
export function SkeletonBlocks({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  const pulseStyle = usePulseStyle(true);
  return (
    <Animated.View
      {...(className === undefined ? {} : { className })}
      style={pulseStyle}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <PulseOwnedByBlocksContext value>{children}</PulseOwnedByBlocksContext>
    </Animated.View>
  );
}

export function Skeleton({
  className,
  animated = true,
  testID,
  matchText,
  children,
}: {
  /** Size / radius / spacing -- match the corresponding ready-state block directly. */
  className: string;
  /** false = static block without pulse (for permanent states like unavailable market). */
  animated?: boolean;
  testID?: string;
  /** ClassName of the ready-state text line (font size / weight / line-height, excluding color) -- cloned as transparent Text to measure height. */
  matchText?: string;
  /** Transparent text used for height measurement; takes precedence over matchText. */
  children?: ReactNode;
}) {
  const pulseOwnedByBlocks = use(PulseOwnedByBlocksContext);
  const pulseStyle = usePulseStyle(animated && !pulseOwnedByBlocks);

  return (
    <Animated.View testID={testID} className={`bg-fill-regular ${className}`} style={pulseStyle}>
      {children ?? (matchText ? <Text className={`${matchText} text-transparent`}>—</Text> : null)}
    </Animated.View>
  );
}
