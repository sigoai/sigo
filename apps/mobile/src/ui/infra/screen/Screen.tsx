// Screen root container: declares screen surface and paints its background. Sigo has no ThemeScope or native transparent header;
// `plain` / `chat` use background, and `grouped` uses grouped-background (iOS settings gray, falling back to background on Android).
import type { ReactNode } from "react";
import { View } from "react-native";

/** `plain` / `chat` = workbench canvas background; `grouped` = settings grouped gray background (grouped-background). */
export type ScreenSurface = "plain" | "grouped" | "chat";

export function Screen({
  surface,
  className,
  testID,
  children,
}: {
  readonly surface: ScreenSurface;
  readonly className?: string;
  readonly testID?: string;
  /** Berth API compatibility prop; ignored because Sigo has no native transparent header. */
  readonly underHeader?: boolean;
  readonly children: ReactNode;
}) {
  const background = surface === "grouped" ? "bg-surface-grouped" : "bg-surface-canvas";
  return (
    <View testID={testID} className={`flex-1 ${background} ${className ?? ""}`}>
      {children}
    </View>
  );
}
