// Glass circle button (iOS 26+): `@expo/ui` SwiftUI `Button` + SF Symbol + `glass` / `glassProminent`.
// Glyph, glass material, pressed state, and accessibility fallback are handled by the system; Android and older iOS use the solid circle in `GlassIconButton.tsx`.
import { Image, Button as SwiftButton } from "@expo/ui/swift-ui";
import {
  accessibilityIdentifier,
  buttonBorderShape,
  buttonStyle,
  font,
  foregroundStyle,
  frame,
  imageScale,
  accessibilityLabel as swiftAccessibilityLabel,
  disabled as swiftDisabled,
  tint,
} from "@expo/ui/swift-ui/modifiers";

import { iosMetrics } from "../../../platform/theme/shape.generated.ts";
import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { ICON_SF_SYMBOLS, type IconName } from "../../foundation/iconName.ts";
import { SwiftUIHost } from "../../infra/swift-ui-host/SwiftUIHost.tsx";

const GLASS_LABEL_PAD = 7;
const LABEL_FRAME = iosMetrics["bar-button"] - 2 * GLASS_LABEL_PAD;
const BAR_SYMBOL_POINT_SIZE = 17;

interface GlassIconButtonProps {
  readonly name: IconName;
  readonly accessibilityLabel: string;
  readonly onPress?: (() => void) | undefined;
  readonly variant?: "glass" | "prominent";
  readonly disabled?: boolean;
  readonly testID?: string | undefined;
}

export function GlassIconButton({
  name,
  accessibilityLabel,
  onPress,
  variant = "glass",
  disabled = false,
  testID,
}: GlassIconButtonProps) {
  const colors = useThemeColors();
  // Disabled prominent falls back to regular glass; system dimming makes the glyph nearly invisible on a dark fill.
  const prominent = variant === "prominent" && !disabled;
  // Attach testID only to the SwiftUI Button; attaching to both produces two clickable nodes with the same id in the a11y tree.
  return (
    <SwiftUIHost matchContents>
      <SwiftButton
        onPress={onPress ?? (() => undefined)}
        modifiers={[
          buttonStyle(prominent ? "glassProminent" : "glass"),
          buttonBorderShape("circle"),
          ...(prominent ? [tint(colors.fillPrimary)] : []),
          foregroundStyle(prominent ? colors.fgOnPrimary : colors.fg),
          swiftDisabled(disabled),
          swiftAccessibilityLabel(accessibilityLabel),
          ...(testID === undefined ? [] : [accessibilityIdentifier(testID)]),
        ]}
      >
        <Image
          systemName={ICON_SF_SYMBOLS[name]}
          modifiers={[
            font({ size: BAR_SYMBOL_POINT_SIZE, weight: "medium" }),
            imageScale("large"),
            frame({ width: LABEL_FRAME, height: LABEL_FRAME }),
          ]}
        />
      </SwiftButton>
    </SwiftUIHost>
  );
}
