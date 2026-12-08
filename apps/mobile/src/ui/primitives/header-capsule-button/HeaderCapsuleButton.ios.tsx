import { RNHostView, Button as SwiftButton } from "@expo/ui/swift-ui";
import {
  accessibilityIdentifier,
  buttonStyle,
  glassEffect,
  accessibilityLabel as swiftAccessibilityLabel,
} from "@expo/ui/swift-ui/modifiers";
// Navigation bar title capsule (iOS 26+): SwiftUI `Button` (plain) + interactive `glassEffect(.regular, capsule)`.
// RN content is hosted in the SwiftUI label via `RNHostView`; presses are handled by the SwiftUI Button.
import type { ReactNode } from "react";
import { View } from "react-native";

import { SwiftUIHost } from "../../infra/swift-ui-host/SwiftUIHost.tsx";

interface HeaderCapsuleButtonProps {
  readonly accessibilityLabel: string;
  readonly onPress: () => void;
  readonly testID?: string;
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
    <SwiftUIHost matchContents>
      <SwiftButton
        onPress={onPress}
        modifiers={[
          buttonStyle("plain"),
          glassEffect({ glass: { variant: "regular", interactive: true }, shape: "capsule" }),
          swiftAccessibilityLabel(accessibilityLabel),
          ...(testID === undefined ? [] : [accessibilityIdentifier(testID)]),
        ]}
      >
        <RNHostView matchContents>
          <View className={CONTENT_CLASS}>{children}</View>
        </RNHostView>
      </SwiftButton>
    </SwiftUIHost>
  );
}
