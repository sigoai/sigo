// Settings row: value / chevron / pull-down menu / control; destructive renders in danger color.
import type { ReactNode } from "react";
import { Pressable, Text, View, type PressableProps } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { toneClass } from "../../foundation/toneClass.ts";
import { Icon } from "../../primitives/icon/Icon.tsx";
import { Menu, type MenuOption } from "../menu/Menu.tsx";

/** Trailing pull-down menu: trigger shows current option label + expand chevron. */
export interface SettingsRowMenu<T extends string> {
  readonly title: string;
  readonly options: ReadonlyArray<MenuOption<T>>;
  readonly value: T;
  readonly onSelect: (value: T) => void;
  readonly testID: string;
}

export interface SettingsRowProps<T extends string = string> {
  label: ReactNode;
  sub?: ReactNode;
  control?: ReactNode;
  value?: ReactNode;
  chevron?: boolean;
  /** Trailing pull-down menu; row tap opens the menu, so do not also pass onPress. */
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
    <Text
      className={`text-body font-semibold ${toneClass(destructive ? "destructive" : undefined)}`}
    >
      {children}
    </Text>
  );
}

function MenuControl<T extends string>({ menu }: { menu: SettingsRowMenu<T> }) {
  const colors = useThemeColors();
  const selected = menu.options.find((option) => option.value === menu.value);
  return (
    <Menu
      title={menu.title}
      options={menu.options}
      value={menu.value}
      onSelect={menu.onSelect}
      testID={menu.testID}
    >
      <View className="flex-row items-center gap-1.5">
        {selected !== undefined && (
          <Text className="text-body text-fg-muted">{selected.label}</Text>
        )}
        <Icon name="chevron-expand" size={14} color={colors.fgSubtle} />
      </View>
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
  const className = "pl-4";
  const bodyClassName = "min-h-[52px] flex-row items-center justify-between gap-3 py-3 pr-4".concat(
    last ? "" : " border-b border-line-hair",
  );
  const resolvedControl =
    control ??
    (menu !== undefined ? <MenuControl menu={menu} /> : undefined) ??
    (value !== undefined || chevron || trailingDot ? (
      <View className="flex-row items-center gap-1.5">
        {trailingDot && <WarningDot />}
        {value !== undefined && <Text className="text-body text-fg-subtle">{value}</Text>}
        {chevron && <Icon name="chevron-forward" size={17} color={colors.fgSubtle} />}
      </View>
    ) : undefined);
  const content = (
    <View className={bodyClassName}>
      {leading !== undefined && <View className="shrink-0">{leading}</View>}
      <View className="min-w-0 flex-1">
        <View className="flex-row items-center gap-[6px]">
          <RowLabel destructive={destructive}>{label}</RowLabel>
          {dot && <WarningDot />}
        </View>
        {sub !== undefined && <RowSub>{sub}</RowSub>}
      </View>
      {resolvedControl !== undefined && <View className="shrink-0">{resolvedControl}</View>}
    </View>
  );

  if (onPress === undefined) {
    return (
      <View className={className} testID={testID}>
        {content}
      </View>
    );
  }

  return (
    <Pressable
      className={className}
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
