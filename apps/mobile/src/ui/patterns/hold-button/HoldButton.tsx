// Hold-to-confirm button: looks like `Button`, fills a progress overlay from left to right while held, and submits once when complete.
// Handles only gesture, timer, and visuals: starts timing on press-in, cancels on release / drag-out / disabled;
// invokes `onConfirm` when full duration elapses, and releasing afterwards does not re-trigger. No onPress: single tap never submits.
// `loading` (in-flight submit) forwards to `Button`: shows spinner, disables press, and hides the progress layer.
// Capsule clipping is attached only to the progress layer's clip wrapper, not the outer container, or Button's hitSlop would break.
import { useEffect, useEffectEvent, useState, type ComponentProps } from "react";
import { View } from "react-native";
import Animated from "react-native-reanimated";

import { BUTTON_SIZE_HEIGHT } from "../../foundation/buttonSize.ts";
import { motionEasings } from "../../foundation/motionTokens.ts";
import { capsule } from "../../foundation/radius.ts";
import { Button } from "../../primitives/button/Button.tsx";

/** Hold duration in ms before confirming; callers can override with `duration`. */
const HOLD_DURATION_MS = 900;

/** Progress overlay tint tracks each button variant's foreground color for contrast. */
const PROGRESS_TINT = {
  accent: "bg-fg-on-accent/25",
  primary: "bg-fg-on-primary/25",
  secondary: "bg-fg/25",
  outline: "bg-fg/25",
  ghost: "bg-fg/25",
  link: "bg-fg/25",
  destructive: "bg-fg-on-danger/25",
} as const;

type HoldButtonProps = Omit<
  ComponentProps<typeof Button>,
  "onPress" | "onPressIn" | "onPressOut"
> & {
  /** Invoked once after holding for the full duration. */
  readonly onConfirm: () => void;
  /** Hold duration to confirm (ms), defaults to 900. */
  readonly duration?: number;
};

export function HoldButton({
  onConfirm,
  duration = HOLD_DURATION_MS,
  variant = "accent",
  full,
  size = "large",
  disabled,
  loading,
  ...buttonProps
}: HoldButtonProps) {
  const [holding, setHolding] = useState(false);
  const confirm = useEffectEvent(onConfirm);
  const inert = disabled === true || loading === true;
  const radius = capsule(BUTTON_SIZE_HEIGHT[size]);

  useEffect(() => {
    if (!holding) return;
    const timer = setTimeout(() => {
      setHolding(false);
      confirm();
    }, duration);
    return () => clearTimeout(timer);
  }, [holding, duration]);

  const progress = holding ? 1 : 0;

  return (
    <View className={`relative ${full ? "w-full" : ""}`}>
      <Button
        {...buttonProps}
        variant={variant}
        size={size}
        {...(full === true ? { full: true } : {})}
        disabled={inert}
        {...(loading === true ? { loading: true } : {})}
        onPressIn={() => {
          if (!inert) setHolding(true);
        }}
        onPressOut={() => setHolding(false)}
      />
      {loading === true ? null : (
        <View
          testID={
            buttonProps.testID === undefined ? undefined : `${buttonProps.testID}-progress-clip`
          }
          pointerEvents="none"
          className="absolute inset-0 overflow-hidden"
          style={{ borderRadius: radius }}
        >
          <Animated.View
            testID={buttonProps.testID === undefined ? undefined : `${buttonProps.testID}-progress`}
            className={`absolute inset-y-0 left-0 ${PROGRESS_TINT[variant]}`}
            style={{
              width: `${progress * 100}%`,
              transitionProperty: "width",
              transitionDuration: duration,
              transitionTimingFunction: motionEasings.toggle,
            }}
          />
        </View>
      )}
    </View>
  );
}
