// Navigation bar title capsule (Android / iOS < 26 fallback): 44pt transparent Pressable matching the iOS glass layout.
import type { ReactNode } from "react";
import { Pressable } from "react-native";

interface HeaderCapsuleButtonProps {
  readonly accessibilityLabel: string;
  readonly onPress: () => void;
  readonly testID?: string;
  /** Horizontal, vertically centered visual content; do not nest another Pressable inside. */
  readonly children: ReactNode;
}

const CONTENT_CLASS =
  "h-[44px] min-w-0 max-w-full flex-row items-center gap-[8px] rounded-full pl-[6px] pr-[14px]";

export function HeaderCapsuleButton({
  accessibilityLabel,
  onPress,
  testID,
  children,
}: HeaderCapsuleButtonProps) {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      className={`${CONTENT_CLASS} active:bg-fill-regular`}
    >
      {children}
    </Pressable>
  );
}
