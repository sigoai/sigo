import type { ButtonVariant } from "@sigo/design-tokens";
// Button -- Sigo port of Berth `Btn`: NativeWind className, variant / size / full width / disabled / loading / leading & trailing icons.
// Variant names come from @sigo/design-tokens ButtonVariant (excluding trading-direction and prediction-outcome variants);
// text-only variants (ghost / link) have no border or horizontal padding and rely on hitSlop for touch target size.
// `accent` (brand accent fill + accent-foreground) is the default primary CTA variant (matching `--tint` fill on IOS* boards).
import { Children, Fragment, isValidElement, type ReactNode } from "react";
import { Text, View, type StyleProp, type ViewStyle } from "react-native";

import type { ThemePalette } from "../../../platform/theme/palette.ts";
import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { BUTTON_SIZE_HEIGHT, type ButtonSize } from "../../foundation/buttonSize.ts";
import { hitSlopFor } from "../../foundation/hitTarget.ts";
import type { IconName } from "../../foundation/iconName.ts";
import { capsule } from "../../foundation/radius.ts";
import { Icon } from "../icon/Icon.tsx";
import { Press } from "../press/Press.tsx";
import { OnFillSpinner } from "../spinner/Spinner.tsx";

type Variant = ButtonVariant;
type Size = ButtonSize;

interface ButtonProps {
  children: ReactNode;
  onPress?: (() => void) | undefined;
  /** Press down / release callbacks (for long-press interactions). */
  onPressIn?: (() => void) | undefined;
  onPressOut?: (() => void) | undefined;
  variant?: Variant;
  size?: Size;
  /** Leading icon; color and size follow variant / size (never caller-chosen). Replaced by spinner when loading. */
  leftIcon?: IconName | undefined;
  /** Trailing icon. */
  rightIcon?: IconName | undefined;
  full?: boolean;
  disabled?: boolean;
  /** Async action in flight: shows spinner before label, ignores presses, reports busy to screen readers; keeps variant background color. */
  loading?: boolean | undefined;
  /** Accepts layout classes only (margins / alignment / flex); colors, font sizes, and radii belong to the variant. */
  className?: string | undefined;
  style?: StyleProp<ViewStyle>;
  testID?: string | undefined;
  accessibilityLabel?: string | undefined;
  /** Secondary line below the main label; button height stays fixed by size. */
  sub?: string | null;
}

const VARIANT_BG = {
  accent: "bg-accent",
  primary: "bg-fill-primary",
  secondary: "bg-fill-key",
  outline: "bg-transparent border border-line",
  ghost: "bg-transparent",
  link: "bg-transparent",
  destructive: "bg-danger",
} satisfies Record<Variant, string>;

// Keep spinner, icon, and text colors unified per button: className and imperative token live side by side in one table.
const VARIANT_FOREGROUND = {
  accent: { text: "text-fg-on-accent", token: "fgOnAccent" },
  primary: { text: "text-fg-on-primary", token: "fgOnPrimary" },
  secondary: { text: "text-fg", token: "fg" },
  outline: { text: "text-fg", token: "fg" },
  ghost: { text: "text-accent", token: "accent" },
  link: { text: "text-accent", token: "accent" },
  destructive: { text: "text-fg-on-danger", token: "fgOnDanger" },
} satisfies Record<Variant, { readonly text: string; readonly token: keyof ThemePalette }>;

const SIZE_PAD_X = "px-[12px]";
const TEXT_ONLY_HIT_SLOP = 8;
const SIZE_GAP: Record<Size, string> = {
  small: "gap-[4px]",
  regular: "gap-[6px]",
  large: "gap-[8px]",
};
const SIZE_ICON: Record<Size, number> = { small: 12, regular: 16, large: 18 };
const SIZE_TEXT: Record<Size, string> = {
  small: "text-label",
  regular: "text-body",
  large: "text-title",
};

/** What `<View>` becomes: the JSX runtime of NativeWind puts its own component in its place. */
const BOX = (<View />).type;

function hasBoxChild(children: ReactNode): boolean {
  return Children.toArray(children).some((child) => {
    if (!isValidElement(child)) return false;
    if (child.type === BOX) return true;
    if (child.type === Fragment)
      return hasBoxChild((child.props as { readonly children?: ReactNode }).children);
    return false;
  });
}

function labelBlock(
  children: ReactNode,
  textClassName: string,
  sub: string | null | undefined,
  dimmed: boolean | undefined,
  variant: Variant,
): ReactNode {
  if (Children.count(children) === 0 && (sub == null || sub === "")) return null;
  const main =
    Children.count(children) === 0 ? null : hasBoxChild(children) ? (
      children
    ) : (
      <Text className={textClassName}>{children}</Text>
    );
  if (sub == null || sub === "") return main;
  const subClassName = `font-mono-medium text-caption leading-[14px] ${dimmed ? "text-fg-disabled" : VARIANT_FOREGROUND[variant].text}`;
  return (
    <View className="items-center gap-[1px]">
      {main}
      <Text className={subClassName}>{sub}</Text>
    </View>
  );
}

export function Button({
  children,
  onPress,
  onPressIn,
  onPressOut,
  variant = "accent",
  size = "large",
  leftIcon,
  rightIcon,
  full,
  disabled,
  loading,
  className,
  style,
  testID,
  accessibilityLabel,
  sub,
}: ButtonProps) {
  const colors = useThemeColors();
  // `loading` overrides `disabled` visually: in-flight buttons keep their variant fill while remaining non-interactive.
  const dimmed = disabled && !loading;
  const inert = Boolean(disabled || loading);
  const textOnly = variant === "ghost" || variant === "link";
  const bg = dimmed ? (textOnly ? "bg-transparent" : "bg-fill-regular") : VARIANT_BG[variant];
  const foreground: keyof ThemePalette = dimmed ? "fgDisabled" : VARIANT_FOREGROUND[variant].token;
  const iconSize = SIZE_ICON[size];
  // A link has no container, so its label carries a resting underline; ghost stays a plain text button.
  const textClassName = `font-bold tracking-[-0.01em] ${dimmed ? "text-fg-disabled" : VARIANT_FOREGROUND[variant].text} ${SIZE_TEXT[size]} ${variant === "link" ? "underline" : ""}`;
  const height = BUTTON_SIZE_HEIGHT[size];
  const vertical = hitSlopFor(height);
  const textSlop = Math.max(TEXT_ONLY_HIT_SLOP, vertical);
  const hitSlop = textOnly
    ? { top: textSlop, bottom: textSlop, left: textSlop, right: textSlop }
    : { top: vertical, bottom: vertical, left: 0, right: 0 };

  return (
    <Press
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      onPressIn={onPressIn}
      onPressOut={onPressOut}
      disabled={inert}
      hitSlop={hitSlop}
      accessibilityState={{ disabled: inert, busy: Boolean(loading) }}
      className={`flex-row items-center justify-center ${SIZE_GAP[size]} ${bg} ${textOnly ? "" : SIZE_PAD_X} ${full ? "w-full" : ""} ${className ?? ""}`}
      style={[style, { height, borderRadius: capsule(height) }]}
    >
      {loading ? (
        <OnFillSpinner foreground={VARIANT_FOREGROUND[variant].token} />
      ) : leftIcon === undefined ? null : (
        <Icon accessible={false} name={leftIcon} size={iconSize} color={colors[foreground]} />
      )}
      {labelBlock(children, textClassName, sub, dimmed, variant)}
      {rightIcon === undefined ? null : (
        <Icon accessible={false} name={rightIcon} size={iconSize} color={colors[foreground]} />
      )}
    </Press>
  );
}
