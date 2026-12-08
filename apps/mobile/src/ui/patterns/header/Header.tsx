// Header bar: title / titleView / left & right slots / sub-content (tabs / search).
// Sigo does not yet use a native navigation stack (single root view), so both platforms share an in-page JS header;
// system back button and safe areas are handled by the host screen. Retains Berth's declarative props for future navigation stack swap.
import type { ReactNode } from "react";
import { Pressable, Text, TextInput, View } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import type { IconName } from "../../foundation/iconName.ts";
import { IconButton } from "../../primitives/icon-button/IconButton.tsx";

export interface HeaderBarIcon {
  readonly name: IconName;
  readonly accessibilityLabel: string;
  readonly onPress: () => void;
}

interface HeaderSearch {
  readonly placeholder: string;
  readonly onChangeText: (text: string) => void;
  readonly autoFocus?: boolean;
}

export interface HeaderProps {
  title?: string;
  titleView?: ReactNode;
  left?: ReactNode;
  /** Berth API compatibility field; ignored because Sigo's in-page header has no system glass backdrop. */
  leftGlass?: boolean;
  right?: ReactNode;
  rightLabel?: string;
  onRightLabelPress?: () => void;
  rightIcons?: readonly HeaderBarIcon[];
  sub?: ReactNode;
  border?: boolean;
  large?: boolean;
  search?: HeaderSearch;
}

export function Header({
  title,
  titleView,
  left,
  right,
  rightLabel,
  onRightLabelPress,
  rightIcons,
  sub,
  border = true,
  large = false,
  search,
}: HeaderProps) {
  const colors = useThemeColors();
  const fallbackRight =
    right ??
    (rightLabel === undefined ? undefined : (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={rightLabel}
        onPress={onRightLabelPress}
        className="h-[44px] justify-center px-4"
      >
        <Text className="text-title font-semibold leading-[21px] text-fg">{rightLabel}</Text>
      </Pressable>
    )) ??
    (rightIcons === undefined || rightIcons.length === 0 ? undefined : (
      <>
        {rightIcons.map((item) => (
          <IconButton
            key={item.accessibilityLabel}
            name={item.name}
            size={44}
            tone="strong"
            accessibilityLabel={item.accessibilityLabel}
            onPress={item.onPress}
          />
        ))}
      </>
    ));

  return (
    <View className={border ? "border-b border-line-hair" : ""}>
      <View className="min-h-[54px] flex-row items-center gap-2 px-4">
        <View className="min-w-[44px] flex-row items-center justify-start">{left}</View>
        <View className="min-w-0 flex-1 items-center">
          {titleView === undefined ? (
            <Text
              accessibilityRole="header"
              numberOfLines={1}
              className={
                large ? "text-headline font-bold text-fg" : "text-title-lg font-semibold text-fg"
              }
            >
              {title ?? ""}
            </Text>
          ) : (
            titleView
          )}
        </View>
        <View className="min-w-[44px] flex-row items-center justify-end">{fallbackRight}</View>
      </View>
      {search !== undefined && (
        <View className="px-4 pb-3">
          <TextInput
            accessibilityLabel={search.placeholder}
            placeholder={search.placeholder}
            placeholderTextColor={colors.fgMuted}
            autoFocus={search.autoFocus}
            autoCapitalize="none"
            autoCorrect={false}
            onChangeText={search.onChangeText}
            className="h-11 rounded-xl border border-line-well bg-fill-regular px-3 text-body text-fg"
          />
        </View>
      )}
      {sub !== undefined && sub !== null && <View className="px-[18px] pb-3">{sub}</View>}
    </View>
  );
}
