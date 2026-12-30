// What the pages of Settings are made of: cards of rows (board IOSSettings, decision 0236).
import type { ReactNode } from "react";
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";

import { useMobilePlatform } from "../platform/theme/themeState.ts";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import {
  Button,
  Icon,
  Menu,
  PersonMark,
  Toggle,
  type MenuOption,
  type TERMINAL_KEY_PAGES,
} from "../ui/index.ts";

function useAndroid(): boolean {
  return useMobilePlatform() === "android";
}

/** Rows on one card, with a label above it or a sentence under it. */
export function Group({
  label,
  foot,
  first = false,
  top,
  children,
}: {
  readonly label?: string | undefined;
  readonly foot?: string | undefined;
  /** The first card of a page starts closer to the title. */
  readonly first?: boolean;
  /** Stands on the card above its rows. */
  readonly top?: ReactNode;
  readonly children: ReactNode;
}) {
  const android = useAndroid();
  const gap = label !== undefined ? "" : first ? "mt-[4px]" : "mt-[14px]";
  return (
    <View>
      {label !== undefined && <GroupLabel>{label}</GroupLabel>}
      <View
        className={`mx-[16px] overflow-hidden ${gap} ${android ? "rounded-[24px] bg-surface-card" : "rounded-[26px] bg-fill-chip"}`}
      >
        {top}
        {/* Every row draws the line above it, and that of the first is cut off. */}
        <View className="overflow-hidden">
          <View style={styles.rows}>{children}</View>
        </View>
      </View>
      {foot !== undefined && (
        <Text className="px-[34px] pt-[8px] text-body text-fg-muted">{foot}</Text>
      )}
    </View>
  );
}

export function GroupLabel({ children }: { readonly children: string }) {
  const android = useAndroid();
  return (
    <Text
      accessibilityRole="header"
      className={`px-[34px] pb-[8px] text-body text-fg-muted ${android ? "pt-[18px] font-medium" : "pt-[22px] font-semibold"}`}
    >
      {children}
    </Text>
  );
}

/** One row: what is before the text, the text on its line, and what is after it. */
export function RowFrame({
  leading,
  minHeight = "min-h-[52px]",
  children,
}: {
  readonly leading?: ReactNode;
  readonly minHeight?: string;
  readonly children: ReactNode;
}) {
  // From the first accessibility size of iOS on, a value that has no room beside the name goes under it.
  const large = useWindowDimensions().fontScale > 1.5;
  return (
    <View className="flex-row items-center gap-[14px] pl-[18px]">
      {leading}
      <View
        className={`min-w-0 flex-1 flex-row items-center gap-[8px] border-line-overlay-divider pr-[16px] ${minHeight} ${large ? "flex-wrap" : ""}`}
        style={styles.line}
      >
        {children}
      </View>
    </View>
  );
}

function RowText({
  name,
  under,
  tone = "text-fg",
  beside = false,
}: {
  readonly name: string;
  readonly under?: string | undefined;
  readonly tone?: string;
  /** A value stands at the end of the row, so the name keeps the width of its words. */
  readonly beside?: boolean;
}) {
  const large = useWindowDimensions().fontScale > 1.5;
  return (
    <View className={`min-w-0 py-[6px] ${beside && large ? "grow" : "flex-1"}`}>
      <Text className={`text-title ${tone}`}>{name}</Text>
      {under !== undefined && under !== "" && (
        <Text className="text-body text-fg-muted">{under}</Text>
      )}
    </View>
  );
}

function RowValue({ children }: { readonly children: string }) {
  return (
    <Text numberOfLines={1} className="shrink text-title text-fg-muted">
      {children}
    </Text>
  );
}

export function RowChevron() {
  const colors = useThemeColors();
  return <Icon accessible={false} name="chevron-forward" size={16} color={colors.fgMuted} />;
}

/** A fact, or a row that can be pressed. `more`: it opens a page, which iOS shows with a chevron. */
export function Row({
  name,
  value,
  under,
  leading,
  more = false,
  danger = false,
  busy = false,
  onPress,
  testID,
}: {
  readonly name: string;
  readonly value?: string | undefined;
  readonly under?: string | undefined;
  readonly leading?: ReactNode;
  readonly more?: boolean;
  readonly danger?: boolean;
  readonly busy?: boolean;
  readonly onPress?: (() => void) | undefined;
  readonly testID?: string;
}) {
  const android = useAndroid();
  // Material puts the value of a row that opens something under its name.
  const below = under ?? (android && onPress ? value : undefined);
  const beside = android && onPress ? undefined : value;
  const content = (
    <RowFrame leading={leading} {...(below && { minHeight: "min-h-[64px]" })}>
      <RowText
        name={name}
        under={below}
        beside={beside !== undefined && beside !== ""}
        {...(danger && { tone: "text-danger" })}
      />
      {beside !== undefined && beside !== "" && <RowValue>{beside}</RowValue>}
      {more && !android && <RowChevron />}
    </RowFrame>
  );
  if (!onPress) return <View testID={testID}>{content}</View>;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[name, value, under].filter(Boolean).join(", ")}
      accessibilityState={{ busy, disabled: busy }}
      disabled={busy}
      onPress={onPress}
      testID={testID}
      className="active:opacity-60"
    >
      {content}
    </Pressable>
  );
}

/** Whose account it is. */
export function PersonRow({ name, email }: { readonly name: string; readonly email: string }) {
  return (
    <View testID="settings-person">
      <RowFrame leading={<PersonMark name={name} size={48} />} minHeight="min-h-[80px]">
        <PersonText name={name} email={email} />
      </RowFrame>
    </View>
  );
}

export function PersonText({ name, email }: { readonly name: string; readonly email: string }) {
  const android = useAndroid();
  return (
    <View className="min-w-0 flex-1">
      <Text
        numberOfLines={1}
        className={`text-title text-fg ${android ? "font-medium" : "font-semibold"}`}
      >
        {name}
      </Text>
      <Text numberOfLines={1} className="text-body text-fg-muted">
        {email}
      </Text>
    </View>
  );
}

/** A choice from a short list. iOS hangs the menu from the value; on Android the whole row opens it. */
export function PickRow<T extends string>({
  name,
  options,
  value,
  onSelect,
  testID,
}: {
  readonly name: string;
  readonly options: readonly MenuOption<T>[];
  readonly value: T;
  readonly onSelect: (value: T) => void;
  readonly testID: string;
}) {
  const android = useAndroid();
  const colors = useThemeColors();
  const chosen = options.find((option) => option.value === value)?.label ?? "";
  const menu = { title: name, options, value, onSelect, testID };
  if (android)
    return (
      <Menu {...menu} accessibilityLabel={`${name}, ${chosen}`}>
        <RowFrame minHeight="min-h-[64px]">
          <RowText name={name} under={chosen} />
        </RowFrame>
      </Menu>
    );
  return (
    <RowFrame>
      <RowText name={name} beside />
      <Menu {...menu} accessibilityLabel={`${name}, ${chosen}`}>
        <View className="min-h-[44px] flex-row items-center gap-[8px]">
          <Text className="text-title text-fg-muted">{chosen}</Text>
          <Icon accessible={false} name="chevron-expand" size={14} color={colors.fgMuted} />
        </View>
      </Menu>
    </RowFrame>
  );
}

export function ToggleRow({
  name,
  on,
  onChange,
  disabled = false,
  keys,
  testID,
}: {
  readonly name: string;
  readonly on: boolean;
  readonly onChange: (on: boolean) => void;
  readonly disabled?: boolean;
  /** The keys that the row turns on, drawn under its name. */
  readonly keys?: (typeof TERMINAL_KEY_PAGES)[number]["keys"] | undefined;
  readonly testID: string;
}) {
  const colors = useThemeColors();
  return (
    <RowFrame {...(keys && { minHeight: "min-h-[78px]" })}>
      <View className="min-w-0 flex-1 py-[6px]">
        <Text className="text-title text-fg">{name}</Text>
        {keys && (
          <View
            accessible={false}
            importantForAccessibility="no-hide-descendants"
            accessibilityElementsHidden
            className="flex-row flex-wrap gap-[4px] pt-[7px]"
          >
            {keys.map((key) => (
              <View
                key={key.id}
                className="h-[24px] min-w-[24px] items-center justify-center rounded-[7px] bg-fill-strong px-[6px]"
              >
                {key.arrows ? (
                  <Icon accessible={false} name="move" size={12} color={colors.fgMuted} />
                ) : (
                  <Text allowFontScaling={false} className="text-caption text-fg-muted">
                    {key.glyph}
                  </Text>
                )}
              </View>
            ))}
          </View>
        )}
      </View>
      {/* The switch of iOS aligns itself to the top of a row; the box around it is what gets centered. */}
      <View>
        <Toggle
          on={on}
          onChange={onChange}
          disabled={disabled}
          accessibilityLabel={name}
          testID={testID}
        />
      </View>
    </RowFrame>
  );
}

/** What is the matter, and the one button that helps. On a card, or on the page itself. */
export function Message({
  title,
  text,
  action,
  onAction,
  card = false,
  testID,
}: {
  readonly title: string;
  readonly text: string;
  readonly action: string;
  readonly onAction: () => void;
  readonly card?: boolean;
  readonly testID: string;
}) {
  const android = useAndroid();
  return (
    <View className={card ? "gap-[4px] p-[18px]" : "gap-[4px] px-[20px] pt-[12px]"} testID={testID}>
      <Text
        accessibilityRole="header"
        className={`text-title text-fg ${android ? "font-medium" : "font-semibold"}`}
      >
        {title}
      </Text>
      <Text className="text-body text-fg-muted">{text}</Text>
      <Button
        variant="primary"
        size="large"
        full
        className={card ? "mt-[12px]" : "mt-[16px]"}
        onPress={onAction}
        testID={`${testID}-action`}
      >
        {action}
      </Button>
    </View>
  );
}

const styles = StyleSheet.create({
  rows: { marginTop: -StyleSheet.hairlineWidth },
  line: { borderTopWidth: StyleSheet.hairlineWidth },
});
