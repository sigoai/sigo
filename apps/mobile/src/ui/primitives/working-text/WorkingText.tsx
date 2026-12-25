// Words with a light that goes through them once in two seconds: an agent works, or something loads (IOSChat board).
// No spinner and no mark beside them. With reduced motion they stand still.
import { useState } from "react";
import { Text, View } from "react-native";
import Animated, { useReducedMotion } from "react-native-reanimated";

import { motionDurations, motionEasings } from "../../foundation/motionTokens.ts";

/**
 * The light, without a masking library: three windows inside each other, as shares of the words' width. Each shows
 * the same words in the lighter color, and the widest reaches out from under the others, which softens the edge.
 */
const WINDOWS = [0.56, 0.36, 0.18] as const;
/** Three of these on top of each other come to nearly the full color. */
const LAYER_OPACITY = 0.5;

const SWEEP = {
  animationDuration: motionDurations.workingText,
  animationTimingFunction: motionEasings.workingText,
  animationIterationCount: "infinite",
} as const;

function sweep(from: number, to: number) {
  return {
    ...SWEEP,
    animationName: {
      from: { transform: [{ translateX: from }] },
      to: { transform: [{ translateX: to }] },
    },
  };
}

export function WorkingText({ children }: { readonly children: string }) {
  const still = useReducedMotion();
  const [width, setWidth] = useState(0);
  const reach = width * WINDOWS[0];
  return (
    <View className="shrink">
      <Text
        numberOfLines={1}
        className="text-body text-fg-muted"
        onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}
      >
        {children}
      </Text>
      {!still && width > 0 && (
        <View
          pointerEvents="none"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          className="absolute inset-0 overflow-hidden"
        >
          {WINDOWS.map((share) => {
            const window = width * share;
            const inset = (reach - window) / 2;
            const start = inset - reach;
            const end = inset + width;
            return (
              <Animated.View
                // The words' width decides the way: another width starts the light again.
                key={`${share}:${width}`}
                className="absolute inset-y-0 left-0 overflow-hidden"
                style={[{ width: window }, sweep(start, end)]}
              >
                {/* Moves back as its window moves on, so the words in the light stay where the words are. */}
                <Animated.View style={[{ width }, sweep(-start, -end)]}>
                  <Text
                    numberOfLines={1}
                    className="text-body text-fg"
                    style={{ opacity: LAYER_OPACITY }}
                  >
                    {children}
                  </Text>
                </Animated.View>
              </Animated.View>
            );
          })}
        </View>
      )}
    </View>
  );
}
