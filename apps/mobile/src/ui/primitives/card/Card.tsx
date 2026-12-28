// Card surface -- radius + enumerated padding; renders as Pressable when whole card is tappable (`onPress`).
import type { ReactNode } from "react";
import {
  Platform,
  Pressable,
  View,
  type AccessibilityRole,
  type AccessibilityState,
  type StyleProp,
  type ViewProps,
  type ViewStyle,
} from "react-native";

import { iosMetrics } from "../../../platform/theme/shape.generated.ts";
import { RAD } from "../../foundation/radius.ts";

const CARD_PADDING = {
  none: { padding: 0 },
  sm: { padding: 12 },
  md: { padding: 14 },
  lg: { padding: 16 },
  xl: { padding: 20 },
  row: { paddingHorizontal: 14, paddingVertical: 12 },
} as const satisfies Record<string, ViewStyle>;
export type CardPadding = keyof typeof CARD_PADDING;

const IOS_INSET_GROUPED_RADIUS = iosMetrics["grouped-radius"];

/** A list of work: Spaces, agents (rule T5). */
const LIST_RADIUS = { ios: 26, android: 24 } as const;

/** Radius preset: named `RAD` preset, or one resolved per platform: `grouped` (settings group card), `list` (rows of work). */
export type CardRadius = keyof typeof RAD | "grouped" | "list";

function cardRadius(radius: CardRadius): number {
  if (radius === "list") return LIST_RADIUS[Platform.OS === "ios" ? "ios" : "android"];
  if (radius !== "grouped") return RAD[radius];
  return Platform.OS === "ios" ? IOS_INSET_GROUPED_RADIUS : RAD.card;
}

interface CardProps extends Omit<ViewProps, "children" | "style"> {
  children: ReactNode;
  /** Accepts layout classes only (flex / gap / margins / size / overflow); surface, radius, and padding belong to this primitive. */
  className?: string;
  /** Padding preset; defaults to `lg` (16). */
  pad?: CardPadding;
  /** Radius preset (named `RAD` key only, no raw numbers); defaults to `card`. */
  radius?: CardRadius;
  /** Selected state (active account / chosen option): elevates surface to `fill`. */
  selected?: boolean;
  /** On a sheet, whose ground is the card's own color in light: filled, so its edge shows. */
  onSheet?: boolean | undefined;
  /** Makes the whole card tappable: renders as Pressable (defaults to `accessibilityRole="button"`). */
  onPress?: () => void;
  onLongPress?: () => void;
  /** Non-interactive and dimmed opacity. */
  disabled?: boolean;
  /** Async action on this card is in flight: disables presses and reports busy without dimming opacity. */
  loading?: boolean;
  accessibilityRole?: AccessibilityRole;
  accessibilityState?: AccessibilityState;
  style?: StyleProp<ViewStyle>;
}

export function Card({
  children,
  className,
  pad = "lg",
  radius = "card",
  selected = false,
  onSheet = false,
  onPress,
  onLongPress,
  disabled = false,
  loading = false,
  accessibilityRole,
  accessibilityState,
  style,
  ...props
}: CardProps) {
  const surface = selected ? "bg-fill-strong" : onSheet ? "bg-fill-regular" : "bg-surface-card";
  const cardClassName = className === undefined ? surface : `${surface} ${className}`;
  const cardStyle: StyleProp<ViewStyle> = [
    { borderRadius: cardRadius(radius), ...CARD_PADDING[pad] },
    style,
  ];

  if (onPress === undefined) {
    return (
      <View
        {...props}
        accessibilityRole={accessibilityRole}
        accessibilityState={accessibilityState}
        className={cardClassName}
        style={cardStyle}
      >
        {children}
      </View>
    );
  }

  return (
    <Pressable
      {...props}
      onPress={onPress}
      onLongPress={onLongPress}
      disabled={disabled || loading}
      accessibilityRole={accessibilityRole ?? "button"}
      accessibilityState={{ disabled: disabled || loading, busy: loading, ...accessibilityState }}
      className={`${cardClassName} ${disabled && !loading ? "opacity-60" : "active:opacity-60"}`}
      style={cardStyle}
    >
      {children}
    </Pressable>
  );
}
