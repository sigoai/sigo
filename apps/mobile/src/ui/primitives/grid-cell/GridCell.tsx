// Card numeric grid cell (3 columns): label 12 sans / value 12 mono semibold.
// Passing onPress makes the whole cell a hit target; align="right" flushes the third column to the card right edge.
import type { ReactNode } from "react";
import { Pressable, Text, View } from "react-native";

import { toneClass, type TextTone } from "../../foundation/toneClass.ts";

/** Semantic color for the value text: omitted = primary text color; `neutral` = tertiary muted color (zero / no data). */
export type GridCellTone = TextTone;

interface GridCellProps {
  readonly label: string;
  readonly labelTrailing?: ReactNode;
  readonly value?: string;
  /** Composite value node; when provided, replaces plain `value` text rendering. */
  readonly valueNode?: ReactNode;
  readonly tone?: GridCellTone;
  readonly trailing?: ReactNode;
  readonly align?: "left" | "right";
  /** Whole-cell press handler; omitted makes it display-only. */
  readonly onPress?: () => void;
  readonly accessibilityLabel?: string;
  readonly testID?: string;
}

export function GridCell({
  label,
  labelTrailing,
  value,
  valueNode,
  tone,
  trailing,
  align = "left",
  onPress,
  accessibilityLabel,
  testID,
}: GridCellProps) {
  const right = align === "right";
  const className = `w-1/3 py-1 ${right ? "items-end pl-2" : "pr-2"}`;
  const body = (
    <>
      <View className={`flex-row items-center gap-1 ${right ? "justify-end" : ""}`}>
        <Text className="text-label font-normal text-fg-subtle">{label}</Text>
        {labelTrailing}
      </View>
      <View className={`mt-px flex-row items-center gap-1 ${right ? "justify-end" : ""}`}>
        {valueNode ?? (
          <Text className={`shrink text-label font-mono-semibold ${toneClass(tone)}`}>{value}</Text>
        )}
        {trailing}
      </View>
    </>
  );
  if (onPress) {
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        onPress={onPress}
        testID={testID}
        className={`${className} active:opacity-60`}
      >
        {body}
      </Pressable>
    );
  }
  return (
    <View className={className} testID={testID}>
      {body}
    </View>
  );
}
