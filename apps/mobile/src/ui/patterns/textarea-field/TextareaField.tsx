// Multiline boxed input -- fourth member of the input family: `Field` is a fixed-height single-line box that cannot fit long descriptions.
// Shares `Field`'s label / a11y contract: `label` is required (static above the box, since a floating label would overlap the first line),
// and defaults to the accessibility label; the underlying input remains `Input`.
// When `maxLength` is set, displays "used / limit" at the bottom-right of the box.
//
// IMPORTANT: `min-h` must be applied directly to `Input`, not only on the outer View: RN `TextInput` sizes to content by default,
// so when empty only the single placeholder line is tappable and tapping the outer padding does not focus the input.
import { Text, View } from "react-native";

import { Input } from "../../primitives/input/Input.tsx";

export interface TextareaFieldProps {
  readonly value: string;
  readonly onChangeText: (text: string) => void;
  /** Visible label (above the field); also used as the default accessibility label. */
  readonly label: string;
  readonly placeholder?: string;
  /** Native layer enforces the character cap; also enables the character counter. */
  readonly maxLength?: number;
  /** Pass only when the screen reader label differs from the visible label. */
  readonly accessibilityLabel?: string;
  /** testID for the underlying input. */
  readonly testID?: string;
  /** Layout classes (outer margins / flex). */
  readonly className?: string;
  /** `box` (default) = label above box + filled background; `grouped` = HIG grouped card. */
  readonly variant?: "box" | "grouped";
  /** Group footer (`grouped` variant only): muted text below the card. */
  readonly footer?: string;
}

export function TextareaField({
  value,
  onChangeText,
  label,
  placeholder,
  maxLength,
  accessibilityLabel,
  testID,
  className,
  variant = "box",
  footer,
}: TextareaFieldProps) {
  const input = (
    <Input
      {...(testID === undefined ? {} : { testID })}
      accessibilityLabel={accessibilityLabel ?? label}
      {...(placeholder === undefined ? {} : { placeholder })}
      {...(maxLength === undefined ? {} : { maxLength })}
      value={value}
      onChangeText={onChangeText}
      multiline
      textAlignVertical="top"
      // Keep tappable area equal to the visual box height.
      className={
        variant === "grouped"
          ? "max-h-48 min-h-[110px] text-body text-fg"
          : "max-h-48 min-h-28 text-body text-fg"
      }
    />
  );
  if (variant === "grouped")
    return (
      <View {...(className === undefined ? {} : { className })}>
        <Text className="mb-[7px] px-4 text-label font-semibold uppercase tracking-wide text-fg-subtle">
          {label}
        </Text>
        <View className="rounded-card bg-surface-card px-[14px] pb-[8px] pt-[12px]">
          {input}
          {maxLength !== undefined && (
            <Text className="self-end text-caption text-fg-subtle">
              {`${value.length} / ${maxLength}`}
            </Text>
          )}
        </View>
        {footer !== undefined && (
          <Text className="mt-[7px] px-4 text-label text-fg-subtle">{footer}</Text>
        )}
      </View>
    );
  return (
    <View className={className === undefined ? "gap-1.5" : `gap-1.5 ${className}`}>
      <Text className="text-label text-fg-muted">{label}</Text>
      <View className="rounded-card bg-fill-regular px-3.5 py-3">{input}</View>
      {maxLength !== undefined && (
        <Text className="self-end text-caption text-fg-muted">
          {`${value.length} / ${maxLength}`}
        </Text>
      )}
    </View>
  );
}
