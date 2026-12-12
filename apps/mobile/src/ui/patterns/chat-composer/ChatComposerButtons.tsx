// Round buttons of the composer: the Send button (with its long-press options) and 36/40pt icon buttons for the
// expand control and the expanded toolbar.
import { ActivityIndicator, Pressable, type AccessibilityActionEvent } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { hitSlopFor } from "../../foundation/hitTarget.ts";
import type { IconName } from "../../foundation/iconName.ts";
import { Icon } from "../../primitives/icon/Icon.tsx";

export function ComposerIconButton({
  testID,
  label,
  icon,
  size,
  active,
  onPress,
}: {
  readonly testID: string;
  readonly label: string;
  readonly icon: IconName;
  readonly size: 36 | 40;
  readonly active?: boolean;
  readonly onPress: () => void;
}) {
  const colors = useThemeColors();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      {...(active !== undefined && { accessibilityState: { expanded: active } })}
      hitSlop={hitSlopFor(size)}
      onPress={onPress}
      className={`${size === 36 ? "h-[36px] w-[36px]" : "h-[40px] w-[40px]"} shrink-0 items-center justify-center rounded-full ${
        active ? "bg-fill-key-active" : ""
      }`}
    >
      <Icon name={icon} size={20} color={active ? colors.fg : colors.fgMuted} />
    </Pressable>
  );
}

/** 36pt Send circle; `onOpenOptions` adds long-press and the screen reader's `Send options` action. */
export function ComposerSendButton({
  testID,
  label,
  disabled,
  sending,
  onPress,
  onOpenOptions,
}: {
  readonly testID: string;
  readonly label: string;
  readonly disabled: boolean;
  readonly sending: boolean;
  readonly onPress: () => void;
  readonly onOpenOptions: (() => void) | undefined;
}) {
  const colors = useThemeColors();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={disabled ? { disabled: true } : undefined}
      disabled={disabled}
      onPress={onPress}
      {...(onOpenOptions && {
        onLongPress: onOpenOptions,
        accessibilityActions: [{ name: "longpress", label: "Send options" }],
        onAccessibilityAction: ({ nativeEvent }: AccessibilityActionEvent) => {
          if (nativeEvent.actionName === "longpress") onOpenOptions();
        },
      })}
      hitSlop={hitSlopFor(36)}
      className={`h-[36px] w-[36px] shrink-0 items-center justify-center rounded-full ${
        disabled && !sending ? "bg-fill-strong" : "bg-fill-primary active:opacity-60"
      }`}
    >
      {sending ? (
        <ActivityIndicator color={colors.fgOnPrimary} />
      ) : (
        <Icon name="arrow-up" size={18} color={disabled ? colors.fgDisabled : colors.fgOnPrimary} />
      )}
    </Pressable>
  );
}
