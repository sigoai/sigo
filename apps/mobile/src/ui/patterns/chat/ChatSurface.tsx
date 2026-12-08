// Conversation screen shell: persistent top banner + scroll area + bottom-pinned footer. Footer is pinned to the bottom, and its measured height is passed to the list as insetBottom.
import { useState, type ReactNode } from "react";
import { View } from "react-native";

/** Estimated footer height before the first layout measurement (roughly single-line pill + safe area). */
const FOOTER_ESTIMATE = 102;

export function ChatSurface({
  banner,
  footer,
  children,
}: {
  readonly banner?: ReactNode;
  readonly footer: ReactNode;
  /** Scroll area; argument = currently measured footer height (fed to the list as `insetBottom`). */
  readonly children: (footerHeight: number) => ReactNode;
}) {
  const [footerHeight, setFooterHeight] = useState(FOOTER_ESTIMATE);
  return (
    <View className="flex-1">
      {banner}
      <View className="flex-1">
        {children(footerHeight)}
        <View className="absolute inset-x-0 bottom-0">
          <View
            className="bg-surface-canvas"
            onLayout={(event) => setFooterHeight(event.nativeEvent.layout.height)}
          >
            {footer}
          </View>
        </View>
      </View>
    </View>
  );
}
