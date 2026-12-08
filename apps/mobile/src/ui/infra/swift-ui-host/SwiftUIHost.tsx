// Single SwiftUI host portal: all iOS native controls in `src/ui` wrap SwiftUI through here.
//
// Fixes `ignoreSafeArea="all"`: embedded control positioning is governed solely by RN layout, leaving safe-area avoidance to screen containers.
// Theme follows app appearance. Do not import `@expo/ui/swift-ui` Host directly outside this file.
import { Host, type HostProps } from "@expo/ui/swift-ui";

import { useResolvedTheme } from "../../../platform/theme/themeState.ts";

export type SwiftUIHostProps = Omit<HostProps, "ignoreSafeArea" | "colorScheme">;

export function SwiftUIHost(props: SwiftUIHostProps) {
  const theme = useResolvedTheme();
  return <Host {...props} ignoreSafeArea="all" colorScheme={theme} />;
}
