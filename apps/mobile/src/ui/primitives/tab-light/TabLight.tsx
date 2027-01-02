// The light over what waits for the person (board TabLight, decisions 0189 and 0234, rule T19): two rows of dots in the
// colors of the mark, the lower one larger, as light that falls on the card. Same geometry as
// apps/desktop/src/ui/dot-shapes.ts. It comes on once from the middle (decision 0279), then stands still, 5 px above the edge of the view it is put in, which leaves 14 px of
// room there.
import { NEBULA_STOPS } from "@sigo/brand";
import { useId } from "react";
import { View } from "react-native";
import Animated, { useReducedMotion } from "react-native-reanimated";
import Svg, { Defs, LinearGradient, Path, Stop } from "react-native-svg";

import { useResolvedTheme } from "../../../platform/theme/themeState.ts";
import { motionDurations, motionEasings } from "../../foundation/motionTokens.ts";

const WIDTH = 230;
const HEIGHT = 9;
const COUNT = 62;
const ROWS = [
  { y: 2.4, most: 0.95 },
  { y: 6.1, most: 1.6 },
] as const;

/** The dots as one shape: they grow towards the middle and end in nothing. */
const DOTS = Array.from({ length: COUNT }, (_, i) => (i + 0.5) / COUNT)
  .flatMap((t) =>
    ROWS.map(({ y, most }) => ({ x: t * WIDTH, y, r: most * Math.sin(Math.PI * t) ** 0.8 })),
  )
  .filter(({ r }) => r > 0.15)
  .map(({ x, y, r }) => `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0z`)
  .join("");

const OPEN = {
  animationName: {
    from: { opacity: 0, transform: [{ scaleX: 0.1 }] },
    to: { opacity: 1, transform: [{ scaleX: 1 }] },
  },
  animationDuration: motionDurations.lightOpen,
  animationTimingFunction: motionEasings.settle,
} as const;

export function TabLight() {
  const theme = useResolvedTheme();
  const still = useReducedMotion();
  const id = useId();
  // The mark is a circle of colors, so its last stop is its first; a line leaves it out.
  const stops = NEBULA_STOPS.slice(0, -1);
  return (
    <View
      accessible={false}
      pointerEvents="none"
      testID="tab-light"
      className="absolute inset-x-0 top-[-14px] z-[1] items-center"
    >
      <Animated.View style={still ? undefined : OPEN}>
        <Svg width={WIDTH} height={HEIGHT} viewBox={`0 0 ${WIDTH} ${HEIGHT}`}>
          <Defs>
            <LinearGradient id={id} gradientUnits="userSpaceOnUse" x1={0} x2={WIDTH} y1={0} y2={0}>
              {stops.map((color, at) => (
                <Stop key={color} offset={at / (stops.length - 1)} stopColor={color} />
              ))}
            </LinearGradient>
          </Defs>
          <Path d={DOTS} fill={`url(#${id})`} />
          {/* A little lighter in dark and deeper in light, as on the board. */}
          <Path
            d={DOTS}
            fill={theme === "dark" ? "#FFFFFF" : "#111113"}
            fillOpacity={theme === "dark" ? 0.22 : 0.08}
          />
        </Svg>
      </Animated.View>
    </View>
  );
}
