// Settings row: value / chevron / pull-down menu / control; destructive renders in danger color.
// Follows iOS Inset Grouped geometry (IOSSettings board): 48pt minimum height, 17pt regular label,
// and an inset hairline divider starting to the right of any leading icon.
import type { ReactElement, ReactNode } from "react";
import { Platform, Pressable, StyleSheet, Text, View, type PressableProps } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { toneClass } from "../../foundation/toneClass.ts";
import { Icon } from "../../primitives/icon/Icon.tsx";
import { Spinner } from "../../primitives/spinner/Spinner.tsx";
import { Menu, type MenuOption } from "../menu/Menu.tsx";

/** Trailing pull-down menu: trigger shows current option label (or `displayValue`) + expand chevron. */
export interface SettingsRowMenu<T extends string> {
  readonly title: string;
  readonly options: ReadonlyArray<MenuOption<T>>;
  readonly value: T;
  /** Optional trigger summary shown next to the chevron instead of the selected option label. */
  readonly displayValue?: string;
  /** Stands before the value. */
  readonly mark?: ReactNode;
  /** The choice is being saved. */
  readonly busy?: boolean;
  readonly onSelect: (value: T) => void;
  readonly testID: string;
}

export interface SettingsRowProps<T extends string = string> {
  label: ReactNode;
  sub?: ReactNode;
  control?: ReactNode;
  value?: ReactNode;
  chevron?: boolean;
  /**
   * Trailing pull-down menu, so do not also pass onPress. On Android the whole row opens it; on iOS the native
   * SwiftUI menu hangs from the trailing value.
   */
  menu?: SettingsRowMenu<T>;
  dot?: boolean;
  leading?: ReactNode;
  trailingDot?: boolean;
  destructive?: boolean;
  onPress?: () => void;
  last?: boolean;
  testID?: string;
  accessibilityRole?: PressableProps["accessibilityRole"];
  accessibilityState?: PressableProps["accessibilityState"];
  accessibilityLabel?: PressableProps["accessibilityLabel"];
}

function RowLabel({ children, destructive }: { children: ReactNode; destructive: boolean }) {
  if (typeof children !== "string" && typeof children !== "number") return children;
  return (
    <Text className={`text-title ${toneClass(destructive ? "destructive" : undefined)}`}>
      {children}
    </Text>
  );
}

function menuValue<T extends string>(menu: SettingsRowMenu<T>): string | undefined {
  return menu.displayValue ?? menu.options.find((option) => option.value === menu.value)?.label;
}

function MenuTrigger<T extends string>({ menu }: { menu: SettingsRowMenu<T> }) {
  const colors = useThemeColors();
  const value = menuValue(menu);
  return (
    // Wide and as tall as the row, so that a press need not hit the word.
    <View className="min-h-[48px] min-w-[140px] max-w-[250px] flex-row items-center justify-end gap-1.5">
      {menu.mark}
      {value !== undefined && (
        <Text numberOfLines={1} className="shrink text-title text-fg-muted">
          {value}
        </Text>
      )}
      {menu.busy === true && <Spinner tone="neutral" accessibilityLabel="Saving" />}
      <Icon name="chevron-expand" size={14} color={colors.fgSubtle} />
    </View>
  );
}

function MenuControl<T extends string>({
  menu,
  accessibilityLabel,
  children,
}: {
  menu: SettingsRowMenu<T>;
  accessibilityLabel?: string | undefined;
  children: ReactElement;
}) {
  return (
    <Menu
      title={menu.title}
      options={menu.options}
      value={menu.value}
      onSelect={menu.onSelect}
      testID={menu.testID}
      {...(accessibilityLabel !== undefined && { accessibilityLabel })}
    >
      {children}
    </Menu>
  );
}

function WarningDot() {
  return <View className="h-[6px] w-[6px] rounded-full bg-status-attention" />;
}

function RowSub({ children }: { children: ReactNode }) {
  if (typeof children !== "string" && typeof children !== "number") return children;
  return <Text className="mt-0.5 text-label text-fg-subtle">{children}</Text>;
}

export function SettingsRow<T extends string = string>({
  label,
  sub,
  control,
  value,
  chevron = false,
  dot = false,
  leading,
  trailingDot = false,
  menu,
  destructive = false,
  onPress,
  last = true,
  testID,
  accessibilityRole,
  accessibilityState,
  accessibilityLabel,
}: SettingsRowProps<T>) {
  const colors = useThemeColors();
  const rowClassName = "min-h-[48px] flex-row items-center gap-3 px-4";
  const bodyStyle = last
    ? undefined
    : { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.lineHair };
  const rowOpensMenu = Platform.OS === "android";
  const spokenMenu =
    menu &&
    [typeof label === "string" ? label : menu.title, menuValue(menu)].filter(Boolean).join(", ");
  const resolvedControl =
    control ??
    (menu === undefined ? undefined : rowOpensMenu ? (
      <MenuTrigger menu={menu} />
    ) : (
      <MenuControl menu={menu} accessibilityLabel={spokenMenu}>
        <MenuTrigger menu={menu} />
      </MenuControl>
    )) ??
    (value !== undefined || chevron || trailingDot ? (
      <View className="flex-row items-center gap-1.5">
        {trailingDot && <WarningDot />}
        {value !== undefined && <Text className="text-title text-fg-subtle">{value}</Text>}
        {chevron && <Icon name="chevron-forward" size={17} color={colors.fgSubtle} />}
      </View>
    ) : undefined);
  const content = (
    <View className={rowClassName}>
      {leading !== undefined && <View className="shrink-0">{leading}</View>}
      <View
        className="min-h-[48px] min-w-0 flex-1 flex-row items-center justify-between gap-2 py-2"
        style={bodyStyle}
      >
        <View className="min-w-0 flex-1">
          <View className="flex-row items-center gap-[6px]">
            <RowLabel destructive={destructive}>{label}</RowLabel>
            {dot && <WarningDot />}
          </View>
          {sub !== undefined && <RowSub>{sub}</RowSub>}
        </View>
        {resolvedControl !== undefined && (
          <View className={`shrink-0 ${menu === undefined ? "" : "-my-2"}`}>{resolvedControl}</View>
        )}
      </View>
    </View>
  );

  if (menu !== undefined && rowOpensMenu) {
    return (
      <View testID={testID}>
        <MenuControl menu={menu} accessibilityLabel={spokenMenu}>
          {content}
        </MenuControl>
      </View>
    );
  }

  if (onPress === undefined) {
    return <View testID={testID}>{content}</View>;
  }

  return (
    <Pressable
      onPress={onPress}
      testID={testID}
      accessibilityRole={accessibilityRole}
      accessibilityState={accessibilityState}
      accessibilityLabel={accessibilityLabel}
    >
      {content}
    </Pressable>
  );
}
