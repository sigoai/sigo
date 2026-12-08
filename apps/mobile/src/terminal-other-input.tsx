import type { ControlHolder } from "@sigo/terminals/contract";
import { Text, View } from "react-native";

import { useThemeColors } from "./platform/theme/useThemeColors.ts";
import { GlassBackdrop, Icon, RAD } from "./ui/index.ts";

/** Mobile display label for the current holder: "This computer" for the desktop workbench, or "Another device" when unnamed. */
export function holderLabel(holder: ControlHolder | undefined): string {
  if (holder?.kind === "computer") return "This computer";
  return holder?.name || "Another device";
}

/**
 * Other-input notice (IOSStateLostControl): shown when another device types while this device
 * holds control, indicating who typed and whose size drives the layout. Unsent text stays in the
 * composer; sending switches control back to this device. Dismissed after 10s or on next send.
 */
export function TerminalOtherInput({ holder }: { holder: ControlHolder | undefined }) {
  const colors = useThemeColors();
  return (
    <View
      accessibilityRole="alert"
      testID="terminal-other-input"
      className="mx-3 my-1 flex-row items-start gap-3 overflow-hidden rounded-grouped px-4 py-banner-pad"
    >
      <GlassBackdrop shape={{ cornerRadius: RAD.grouped }} />
      <View className="h-9 w-9 items-center justify-center rounded-lg bg-fill-key">
        <Icon accessible={false} name="laptop-outline" size={18} color={colors.fg} />
      </View>
      <View className="flex-1 gap-0.5">
        <Text className="text-body font-semibold text-fg">
          {`${holderLabel(holder)} just typed in this terminal`}
        </Text>
        <Text className="text-label text-fg-muted">
          Layout now follows the other device&apos;s size. Unsent text stays in the input; sending
          switches back to this device.
        </Text>
      </View>
    </View>
  );
}
