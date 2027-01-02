// A button that gets a little smaller and dimmer under the finger, until the finger leaves it (decision 0279). Rows of a
// list keep the plain Pressable: they get a background instead.
import { cssInterop } from "nativewind";
import { useState } from "react";
import { Pressable, type PressableProps, type StyleProp, type ViewStyle } from "react-native";
import Animated, { useReducedMotion } from "react-native-reanimated";

import { motionDurations, motionEasings } from "../../foundation/motionTokens.ts";

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);
cssInterop(AnimatedPressable, { className: "style" });

const MOVES = {
  transitionProperty: ["transform", "opacity"],
  transitionDuration: motionDurations.press,
  transitionTimingFunction: motionEasings.settle,
};
const UP = { opacity: 1, transform: [{ scale: 1 }] };
const DOWN = { opacity: 0.7, transform: [{ scale: 0.97 }] };
const DIM = { ...DOWN, transform: UP.transform };

export function Press({
  onPressIn,
  onPressOut,
  style,
  ...props
}: Omit<PressableProps, "style"> & { readonly style?: StyleProp<ViewStyle> }) {
  const still = useReducedMotion();
  const [pressed, setPressed] = useState(false);
  // A button that stops working under the finger is not told that the finger left.
  if (pressed && props.disabled) setPressed(false);
  return (
    <AnimatedPressable
      {...props}
      onPressIn={(event) => {
        setPressed(true);
        onPressIn?.(event);
      }}
      onPressOut={(event) => {
        setPressed(false);
        onPressOut?.(event);
      }}
      style={[style, MOVES, pressed ? (still ? DIM : DOWN) : UP]}
    />
  );
}
