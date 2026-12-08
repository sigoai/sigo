// Key-value row: label on left, value on right.
import type { ReactNode } from "react";
import { Pressable, Text, View } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { toneClass, type TextTone } from "../../foundation/toneClass.ts";
import { Icon } from "../icon/Icon.tsx";

/** Semantic color for value: omitted = foreground color; `neutral` = tertiary muted color (no value / always muted / unavailable). */
export type RowTone = TextTone;

/**
 * Size presets (font size + vertical spacing):
 * - `xs` -- label size, no vertical padding: compact key-value pairs stacked by gap inside list cards, single-line truncated value;
 * - `sm` -- body, 5px vertical padding: long summaries such as confirmation dialogs;
 * - `md` -- body, 9px vertical padding: default, form summaries / detail sheets;
 * - `lg` -- body, 14px vertical padding: standalone list rows.
 */
export type RowSize = "xs" | "sm" | "md" | "lg";

const SIZE_STYLE: Record<RowSize, { readonly row: string; readonly text: string }> = {
  xs: { row: "items-baseline", text: "text-label" },
  sm: { row: "items-center py-[5px]", text: "text-body" },
  md: { row: "items-center py-[9px]", text: "text-body" },
  lg: { row: "items-center py-3.5", text: "text-body" },
};

interface RowProps {
  readonly label: ReactNode;
  /** Formatted value; can be a node. Omit for navigation-only rows (with `chevron` + `onPress`). */
  readonly value?: ReactNode;
  readonly size?: RowSize;
  readonly tone?: RowTone;
  /** Use monospace for value, default true; pass false for non-numeric content to use proportional font + tabular-nums. */
  readonly mono?: boolean;
  /** Secondary annotation after value (e.g. unit / conversion), muted. */
  readonly sub?: ReactNode;
  /** Top hairline divider: enable on all rows except the first in a divided list. */
  readonly divider?: boolean;
  /** 14px horizontal padding: enable when placing rows directly inside `Card pad="none"` and needing edge inset. */
  readonly inset?: boolean;
  /** Trailing accessory slot after value (loading skeleton bar, copy button, or other non-text node). */
  readonly trailing?: ReactNode;
  /** Right chevron after value (navigation row). */
  readonly chevron?: boolean;
  /** Whole-row press handler. When provided, `testID` is attached to the row button and value derives `${testID}-value`. */
  readonly onPress?: () => void;
  /**
   * Test anchor: defaults to the value node; when `onPress` is set, moves to the row button and value gets `${testID}-value`.
   */
  readonly testID?: string;
  readonly subTestID?: string;
  /** Screen-reader label for the row button (used with `onPress`). */
  readonly accessibilityLabel?: string;
  /** Screen-reader label for value: announce semantics when conveyed by color. */
  readonly valueAccessibilityLabel?: string;
  /** A11y hint when label is pressable. */
  readonly infoHint?: string;
  /** Only the label is pressable: underlined label + info icon. */
  readonly onLabelPress?: () => void;
  readonly labelAccessibilityLabel?: string;
  readonly labelTestID?: string;
  /** Layout classes only (margin / flex). */
  readonly className?: string;
}

export function Row({
  label,
  value,
  size = "md",
  tone,
  mono = true,
  sub,
  divider = false,
  inset = false,
  trailing,
  chevron = false,
  onPress,
  testID,
  subTestID,
  accessibilityLabel,
  valueAccessibilityLabel,
  infoHint,
  onLabelPress,
  labelAccessibilityLabel,
  labelTestID,
  className,
}: RowProps) {
  const colors = useThemeColors();
  const style = SIZE_STYLE[size];
  const pressable = onPress !== undefined;
  const valueTestID = pressable && testID !== undefined ? `${testID}-value` : testID;
  const rowClassName = `flex-row justify-between gap-3 ${style.row}${inset ? " px-3.5" : ""}${divider ? " border-t border-line-hair" : ""} ${className ?? ""}`;

  const labelText = (
    <Text
      className={`shrink-0 font-medium text-fg-muted ${style.text}${onLabelPress === undefined ? "" : " underline"}`}
    >
      {label}
    </Text>
  );
  const valueText =
    value === undefined ? null : (
      <Text
        testID={valueTestID}
        accessibilityLabel={valueAccessibilityLabel}
        numberOfLines={size === "xs" ? 1 : undefined}
        className={`shrink text-right ${style.text} ${mono ? "font-mono-semibold" : "font-semibold tabular-nums"} ${toneClass(tone)}`}
      >
        {sub == null
          ? value
          : [
              value,
              <Text key="sub" testID={subTestID} className="font-normal text-fg-subtle">
                {" "}
                {sub}
              </Text>,
            ]}
      </Text>
    );

  const content = (
    <>
      {onLabelPress === undefined ? (
        labelText
      ) : (
        <Pressable
          testID={labelTestID}
          accessibilityRole="button"
          accessibilityLabel={
            labelAccessibilityLabel ?? (typeof label === "string" ? label : undefined)
          }
          accessibilityHint={infoHint}
          onPress={onLabelPress}
          hitSlop={8}
          className="shrink-0 flex-row items-center gap-0.5"
        >
          {labelText}
          <Icon
            name="information-circle-outline"
            size={12}
            color={colors.fgMuted}
            accessible={false}
          />
        </Pressable>
      )}
      {trailing === undefined && !chevron ? (
        valueText
      ) : (
        <View className="shrink flex-row items-center gap-1.5">
          {valueText}
          {trailing}
          {chevron && <Icon name="chevron-forward" size={16} color={colors.fgSubtle} />}
        </View>
      )}
    </>
  );

  if (pressable) {
    return (
      <Pressable
        testID={testID}
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        onPress={onPress}
        className={`${rowClassName} active:opacity-60`}
      >
        {content}
      </Pressable>
    );
  }
  return <View className={rowClassName}>{content}</View>;
}
