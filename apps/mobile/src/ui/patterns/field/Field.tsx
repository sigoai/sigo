// Sole implementation of the boxed input field -- floating label variant (replacing placeholder style):
// centered as a placeholder when empty and unfocused, then scales and lifts to the top-left when focused or non-empty.
//
// Four fixed size presets from the design spec; numeric height / pad / radius / fontSize props are intentionally omitted:
//   md (default) = primary: 52(r14) / pad 14 / value 16 / rest 14 / label 11
//   sm           = compact two-column: 46(r12) / pad 13 / value 14 / rest 14
//   ticket       = ticket box: 48(r12) / value 16 / rest 14
//   auth         = login / onboarding large box: 56(r14) / pad 18 / value 16 / rest 16
//
// Values default to tabular/monospace digits; pass `mono={false}` for regular font.
// Animated with Reanimated 4 CSS transitions on `transform` (scale + translateY), leaving `fontSize` unchanged.
import { useState, type ReactNode, type Ref } from "react";
import { Pressable, Text, View, type TextInputInstance, type TextInputProps } from "react-native";
import Animated from "react-native-reanimated";

import { type TypeRamp, useTypeRamp } from "../../../platform/theme/typeRamp.ts";
import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { motionDurations, motionEasings } from "../../foundation/motionTokens.ts";
import { RAD } from "../../foundation/radius.ts";
import { Icon } from "../../primitives/icon/Icon.tsx";
import { Input } from "../../primitives/input/Input.tsx";
import { numericDoneLabel } from "../../primitives/input/numericKeyboardAccessory.ts";

export type FieldSize = "md" | "sm" | "ticket" | "auth";

interface FieldMetrics {
  readonly height: number;
  readonly radius: number;
  readonly pad: number;
  readonly fontSize: number;
  /** Resting label font size when acting as placeholder. */
  readonly restSize: number;
  /** Lifted label font size -- used only to compute scale ratio without changing fontSize. */
  readonly labelSize: number;
  readonly gap: number;
}

/** Font sizes follow the platform type ramp (useTypeRamp); size tiers are identical across platforms. */
function fieldMetrics(typeRamp: TypeRamp): Record<FieldSize, FieldMetrics> {
  return {
    md: {
      height: 52,
      radius: RAD.card,
      pad: 14,
      fontSize: typeRamp.title.size,
      restSize: typeRamp.body.size,
      labelSize: typeRamp.caption.size,
      gap: 5,
    },
    sm: {
      height: 46,
      radius: RAD.xl,
      pad: 13,
      fontSize: typeRamp.body.size,
      restSize: typeRamp.body.size,
      labelSize: typeRamp.caption.size,
      gap: 5,
    },
    ticket: {
      height: 48,
      radius: RAD.xl,
      pad: 12,
      fontSize: typeRamp.title.size,
      restSize: typeRamp.body.size,
      labelSize: typeRamp.caption.size,
      gap: 5,
    },
    auth: {
      height: 56,
      radius: RAD.card,
      pad: 18,
      fontSize: typeRamp.title.size,
      restSize: typeRamp.title.size,
      labelSize: typeRamp.caption.size,
      gap: 5,
    },
  };
}

/** Vertical positioning of the value row and label row. */
function layoutOf(m: FieldMetrics) {
  const valueHeight = m.fontSize * 1.1;
  const bottom = Math.max(3, Math.round((m.height - valueHeight - m.labelSize - m.gap) / 2));
  return {
    valueHeight,
    /** Bottom inset of the value row from the box bottom. */
    bottom,
    /** Vertical lift of the label (box center -> label line above the value row). */
    lift: bottom + valueHeight + m.gap + m.labelSize / 2 - m.height / 2,
    /** Scale ratio when lifted -- expresses size change via transform to avoid text reflow. */
    scale: m.labelSize / m.restSize,
  };
}

/**
 * Input behavior axis -- keyboard type / autofill / submit key, forwarded directly to the underlying input.
 * Uses an explicit `Pick` allowlist instead of all `TextInputProps` so box metrics and colors stay encapsulated.
 */
type FieldInputBehavior = Pick<
  TextInputProps,
  | "autoCapitalize"
  | "autoComplete"
  | "autoCorrect"
  | "autoFocus"
  | "keyboardType"
  | "maxLength"
  | "returnKeyType"
  | "textContentType"
  | "onSubmitEditing"
  | "selectTextOnFocus"
  | "secureTextEntry"
>;

export interface FieldProps extends FieldInputBehavior {
  value: string;
  onChangeText: (text: string) => void;
  /** Visible floating label; also used as the default accessibility label. */
  label: string;
  editable?: boolean;
  inputMode?: "decimal" | "numeric" | "email";
  /** Size tier (default md). */
  size?: FieldSize;
  /** Whether the value uses a monospace digit font (default true); pass false for non-numeric text like email. */
  mono?: boolean;
  /** Shows a clear (x) button when non-empty. */
  onClear?: () => void;
  /** testID for the clear button. */
  clearTestID?: string;
  /**
   * Password input mode: manages masking and the trailing eye toggle (show / hide).
   * Do not also pass `secureTextEntry`, which only forwards the raw prop without the eye toggle.
   */
  secure?: boolean;
  /** Trailing plain-text unit label. */
  unit?: string;
  /** Leading slot content. */
  left?: ReactNode;
  /** Custom trailing slot content (overrides unit). */
  right?: ReactNode;
  /** Container className pass-through (flex sizing / margins). */
  className?: string;
  /** Pass only when the screen-reader label differs from the visible label; defaults to `label`. */
  accessibilityLabel?: string;
  /** testID for the underlying input element. */
  testID?: string;
  /** Ref forwarded to the native TextInput for programmatic focus. */
  inputRef?: Ref<TextInputInstance>;
  onFocus?: () => void;
  onBlur?: () => void;
}

export function Field({
  value,
  onChangeText,
  label,
  editable,
  inputMode,
  size = "md",
  mono = true,
  onClear,
  clearTestID,
  unit,
  left,
  right,
  className,
  accessibilityLabel,
  testID,
  inputRef,
  onFocus,
  onBlur,
  autoCapitalize,
  autoComplete,
  autoCorrect,
  autoFocus,
  keyboardType,
  maxLength,
  returnKeyType,
  textContentType,
  onSubmitEditing,
  selectTextOnFocus,
  secureTextEntry,
  secure = false,
}: FieldProps) {
  const colors = useThemeColors();
  const [focused, setFocused] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const masked = secure && !revealed;
  const doneLabel = numericDoneLabel(inputMode, keyboardType);
  const metrics = fieldMetrics(useTypeRamp())[size];
  const { valueHeight, bottom, lift, scale } = layoutOf(metrics);
  // "Lifted" state = focused or non-empty. Stays up when non-empty so blurring does not cover entered text.
  const up = focused || value.length > 0;

  const rightNode = right ?? unit;
  const hasRight = rightNode !== undefined || (onClear != null && value.length > 0) || secure;
  // Keep gap active so showing the clear button narrows input width without shifting the left slot or text.
  const box = [
    "flex-row items-center bg-fill-regular",
    hasRight || left != null ? (size === "md" ? "gap-2" : "gap-1") : undefined,
    className,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <View
      className={box}
      style={{
        height: metrics.height,
        borderRadius: metrics.radius,
        paddingHorizontal: metrics.pad,
      }}
    >
      {left}
      <View className="h-full min-w-0 flex-1">
        {/* Label layer: fills container and centers vertically with left-center origin so the left edge stays fixed when lifted. */}
        <View className="absolute inset-0 items-start justify-center" pointerEvents="none">
          <Animated.Text
            numberOfLines={1}
            className="font-medium text-fg-subtle"
            style={{
              fontSize: metrics.restSize,
              transformOrigin: "left center",
              transform: [{ translateY: up ? -lift : 0 }, { scale: up ? scale : 1 }],
              transitionProperty: "transform",
              transitionDuration: motionDurations.fieldLabel,
              transitionTimingFunction: motionEasings.fieldLabel,
            }}
          >
            {label}
          </Animated.Text>
        </View>
        {/* Forward input behavior props individually: do not bundle into a rest object and spread,
            which creates a new object each frame and invalidates React Compiler memoization. */}
        <Input
          {...(autoCapitalize === undefined ? {} : { autoCapitalize })}
          {...(autoComplete === undefined ? {} : { autoComplete })}
          {...(autoCorrect === undefined ? {} : { autoCorrect })}
          {...(autoFocus === undefined ? {} : { autoFocus })}
          {...(keyboardType === undefined ? {} : { keyboardType })}
          {...(maxLength === undefined ? {} : { maxLength })}
          {...(returnKeyType === undefined ? {} : { returnKeyType })}
          {...(textContentType === undefined ? {} : { textContentType })}
          {...(onSubmitEditing === undefined ? {} : { onSubmitEditing })}
          {...(selectTextOnFocus === undefined ? {} : { selectTextOnFocus })}
          {...(secure
            ? { secureTextEntry: masked }
            : secureTextEntry === undefined
              ? {}
              : { secureTextEntry })}
          {...(doneLabel === undefined ? {} : { inputAccessoryViewButtonLabel: doneLabel })}
          {...(testID === undefined ? {} : { testID })}
          {...(inputRef === undefined ? {} : { inputRef })}
          accessibilityLabel={accessibilityLabel ?? label}
          value={value}
          onChangeText={onChangeText}
          {...(editable === undefined ? {} : { editable })}
          {...(inputMode === undefined ? {} : { inputMode })}
          onFocus={() => {
            setFocused(true);
            onFocus?.();
          }}
          onBlur={() => {
            setFocused(false);
            onBlur?.();
          }}
          // Fill the entire box rather than just the value row so tapping the upper half also focuses input;
          // top/bottom padding aligns text onto the value row.
          className={mono ? "text-fg font-mono-bold" : "font-semibold text-fg"}
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            paddingTop: metrics.height - bottom - valueHeight,
            paddingBottom: bottom,
            paddingHorizontal: 0,
            fontSize: metrics.fontSize,
          }}
        />
      </View>
      {onClear != null && value.length > 0 && (
        <Pressable
          {...(clearTestID === undefined ? {} : { testID: clearTestID })}
          accessibilityRole="button"
          accessibilityLabel="Clear"
          hitSlop={8}
          onPress={onClear}
        >
          <Icon name="close" size={15} color={colors.fgSubtle} />
        </Pressable>
      )}
      {typeof rightNode === "string" ? (
        <Text className="pl-1 text-body font-bold text-fg">{rightNode}</Text>
      ) : (
        rightNode
      )}
      {secure && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={revealed ? "Hide" : "Show"}
          hitSlop={8}
          onPress={() => setRevealed((current) => !current)}
          className="-mr-[4px] p-[4px]"
        >
          <Icon
            name={revealed ? "eye-off-outline" : "eye-outline"}
            size={18}
            color={colors.fgMuted}
          />
        </Pressable>
      )}
    </View>
  );
}
