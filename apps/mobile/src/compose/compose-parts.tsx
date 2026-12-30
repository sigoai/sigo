// The parts of the sheet that starts something new (board IOSCompose).
import type { ReactNode } from "react";
import { Image, Platform, Pressable, Text, TextInput, View } from "react-native";

import { textSelectionColors } from "../platform/theme/palette.ts";
import { useMobilePlatform } from "../platform/theme/themeState.ts";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { Button, Icon, Spinner } from "../ui/index.ts";

const TAP = Platform.OS === "android" ? 48 : 44;

export function Frame({ children }: { readonly children: ReactNode }) {
  return (
    <View
      accessibilityViewIsModal
      accessibilityLabel="New"
      className="px-[16px] pb-[8px] pt-[20px]"
      testID="compose"
    >
      {children}
    </View>
  );
}

export function Words({
  text,
  heard,
  placeholder,
  onText,
}: {
  readonly text: string;
  /** What the microphone hears so far; undefined while it is closed. */
  readonly heard: string | undefined;
  readonly placeholder: string;
  readonly onText: (text: string) => void;
}) {
  const colors = useThemeColors();
  const platform = useMobilePlatform();
  const style = "min-h-[96px] px-[4px] pb-[12px] text-title-lg font-normal text-fg";
  if (heard !== undefined)
    return (
      <Text accessibilityLiveRegion="polite" className={style} testID="compose-heard">
        {text}
        <Text className="text-fg-muted">{`${text ? " " : ""}${heard || "Listening\u2026"}`}</Text>
      </Text>
    );
  return (
    <TextInput
      autoFocus
      multiline
      accessibilityLabel="What to do"
      placeholder={placeholder}
      placeholderTextColor={colors.fgMuted}
      {...textSelectionColors(colors, platform)}
      value={text}
      onChangeText={onText}
      disableFullscreenUI
      textAlignVertical="top"
      className={`${style} max-h-[216px] pt-0`}
      testID="compose-text"
    />
  );
}

export function Problem({
  text,
  danger,
  button,
}: {
  readonly text: string | undefined;
  readonly danger: boolean;
  readonly button: { readonly label: string; readonly onPress: () => void } | undefined;
}) {
  if (text === undefined) return null;
  return (
    <View
      accessibilityLiveRegion="polite"
      className="mb-[6px] min-h-[44px] flex-row items-center gap-[8px] px-[4px]"
      testID="compose-problem"
    >
      <Text className={`min-w-0 flex-1 text-body ${danger ? "text-danger" : "text-fg-muted"}`}>
        {text}
      </Text>
      {button && (
        <Button variant="secondary" size="regular" onPress={button.onPress}>
          {button.label}
        </Button>
      )}
    </View>
  );
}

export function Chip({
  label,
  shrinks = false,
  onPress,
  testID,
  children,
}: {
  readonly label: string;
  readonly shrinks?: boolean;
  readonly onPress: () => void;
  readonly testID: string;
  readonly children: ReactNode;
}) {
  const colors = useThemeColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      className={`${shrinks ? "min-w-0 shrink" : ""} flex-row items-center gap-[6px] rounded-full bg-fill-regular px-[12px] active:opacity-60`}
      style={{ minHeight: TAP }}
      testID={testID}
    >
      {children}
      <Icon accessible={false} name="chevron-down" size={13} color={colors.fg} />
    </Pressable>
  );
}

export function ChipText({ children }: { readonly children: string }) {
  return (
    <Text numberOfLines={1} className="shrink text-body text-fg">
      {children}
    </Text>
  );
}

export function Tool({
  label,
  icon,
  onPress,
}: {
  readonly label: string;
  readonly icon: "image-outline" | "mic-outline";
  readonly onPress: () => void;
}) {
  const colors = useThemeColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      className="mx-[-5px] items-center justify-center active:opacity-60"
      style={{ width: TAP, height: TAP }}
      testID={`compose-${icon}`}
    >
      <Icon accessible={false} name={icon} size={22} color={colors.fg} />
    </Pressable>
  );
}

export function Send({
  label,
  ready,
  busy,
  onPress,
}: {
  readonly label: string;
  readonly ready: boolean;
  readonly busy: boolean;
  readonly onPress: () => void;
}) {
  const colors = useThemeColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !ready, busy }}
      disabled={!ready}
      onPress={onPress}
      className={`ml-[4px] items-center justify-center rounded-full active:opacity-70 ${ready ? "bg-fill-primary" : "bg-fill-strong"}`}
      style={{ width: TAP, height: TAP }}
      testID="compose-send"
    >
      {busy ? (
        <Spinner />
      ) : (
        <Icon
          accessible={false}
          name="arrow-up"
          size={22}
          color={ready ? colors.fgOnPrimary : colors.fgDisabled}
        />
      )}
    </Pressable>
  );
}

export function Picture({
  uri,
  onRemove,
}: {
  readonly uri: string;
  readonly onRemove: () => void;
}) {
  const colors = useThemeColors();
  return (
    <View className="h-[72px] w-[60px]">
      <Image
        source={{ uri }}
        accessibilityLabel="Picture"
        className="h-full w-full rounded-[12px]"
      />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Remove picture"
        onPress={onRemove}
        className="absolute right-[-16px] top-[-16px] h-[44px] w-[44px] items-center justify-center active:opacity-60"
      >
        <View className="h-[22px] w-[22px] items-center justify-center rounded-full bg-fg">
          <Icon accessible={false} name="close" size={13} color={colors.surfaceModal} />
        </View>
      </Pressable>
    </View>
  );
}
