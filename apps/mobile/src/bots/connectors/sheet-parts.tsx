// What the pages of the Connectors sheet are made of (board IOSConnectors).
import type { ReactNode } from "react";
import { Pressable, Text, View } from "react-native";

import { useMobilePlatform } from "../../platform/theme/themeState.ts";
import { useThemeColors } from "../../platform/theme/useThemeColors.ts";
import { Icon, SheetScrollView } from "../../ui/index.ts";

/** The phone adds no service (rule T16). */
export const HOW_TO_ADD = "To connect a new service, open Sigo on your computer or on the web.";

/** Who uses the connections, and the computer that keeps them. */
export interface ConnectorsPlace {
  readonly botName: string;
  readonly computerName: string;
}

export function SheetPage({
  title,
  lead,
  status = false,
  onBack,
  onClose,
  children,
}: {
  readonly title: string;
  readonly lead?: string | undefined;
  /** The lead is news, so it is announced. */
  readonly status?: boolean;
  readonly onBack?: (() => void) | undefined;
  readonly onClose: () => void;
  readonly children?: ReactNode;
}) {
  const android = useMobilePlatform() === "android";
  return (
    <SheetScrollView contentContainerClassName="px-5 pb-6 pt-4" testID="connectors-page">
      <View className="min-h-[44px] flex-row items-center gap-3">
        {onBack && <RoundButton label="Back to Connectors" icon="chevron-back" onPress={onBack} />}
        <Text
          accessibilityRole="header"
          testID="connectors-title"
          className={`min-w-0 flex-1 text-headline text-fg ${android ? "font-normal" : "font-bold"}`}
        >
          {title}
        </Text>
        <RoundButton label="Close" icon="close" onPress={onClose} />
      </View>
      {lead !== undefined && (
        <Text
          testID="connectors-lead"
          accessibilityLiveRegion={status ? "polite" : "none"}
          className="mt-1 text-title text-fg-muted"
        >
          {lead}
        </Text>
      )}
      {children}
    </SheetScrollView>
  );
}

function RoundButton({
  label,
  icon,
  onPress,
}: {
  readonly label: string;
  readonly icon: "chevron-back" | "close";
  readonly onPress: () => void;
}) {
  const android = useMobilePlatform() === "android";
  const colors = useThemeColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      testID={`connectors-${icon === "close" ? "close" : "back"}`}
      onPress={onPress}
      className={`items-center justify-center rounded-full active:opacity-70 ${android ? "size-12" : "size-11 bg-fill-strong"}`}
    >
      <Icon accessible={false} name={icon} size={18} color={colors.fg} />
    </Pressable>
  );
}

/** Rows on one card. */
export function Group({
  label,
  role,
  children,
}: {
  readonly label?: string | undefined;
  readonly role?: "radiogroup" | undefined;
  readonly children: ReactNode;
}) {
  const android = useMobilePlatform() === "android";
  return (
    <>
      {label !== undefined && (
        <Text
          accessibilityRole="header"
          className="pb-2 pt-5 text-body font-semibold text-fg-muted"
        >
          {label}
        </Text>
      )}
      <View
        accessibilityRole={role}
        accessibilityLabel={role && label}
        className={`-mx-1 overflow-hidden bg-fill-faint ${android ? "rounded-[24px]" : "rounded-[26px]"} ${label === undefined ? "mt-4" : ""}`}
      >
        {children}
      </View>
    </>
  );
}

/** The line between two rows. */
export const ROW_LINE = "border-b-[0.5px] border-line-hair";

/** The button in a row, for the one thing it needs next. */
export function RowButton({
  label,
  accessibilityLabel,
  disabled = false,
  testID,
  onPress,
}: {
  readonly label: string;
  readonly accessibilityLabel?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly testID?: string | undefined;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled }}
      disabled={disabled}
      testID={testID}
      onPress={onPress}
      className={`min-h-[44px] items-center justify-center rounded-full px-3.5 active:opacity-70 ${disabled ? "bg-fill-regular" : "bg-fill-strong"}`}
    >
      <Text className={`text-body font-semibold ${disabled ? "text-fg-disabled" : "text-fg"}`}>
        {label}
      </Text>
    </Pressable>
  );
}

export function Help({
  trouble,
  centered = false,
  children,
}: {
  /** What went wrong, in front of the rest. */
  readonly trouble?: string | undefined;
  readonly centered?: boolean;
  readonly children?: ReactNode;
}) {
  return (
    <Text
      accessibilityLiveRegion="polite"
      accessibilityRole={trouble === undefined ? undefined : "alert"}
      testID="connectors-help"
      className={`mt-2.5 text-body text-fg-muted ${centered ? "text-center" : ""}`}
    >
      {trouble !== undefined && <Text className="text-danger">{trouble} </Text>}
      {children}
    </Text>
  );
}

/** Full-width buttons under each other, one of them filled at most (rule T8). */
export function PageActions({ children }: { readonly children: ReactNode }) {
  return <View className="mt-6 gap-2">{children}</View>;
}
