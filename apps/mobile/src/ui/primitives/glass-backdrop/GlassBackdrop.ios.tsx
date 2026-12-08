import { Rectangle } from "@expo/ui/swift-ui";
import { foregroundStyle, glassEffect } from "@expo/ui/swift-ui/modifiers";
// Liquid Glass backdrop (iOS 26+): uses `@expo/ui` SwiftUI `glassEffect`.
// Transparent `Rectangle` carries the glass effect behind the view so only the material shows; Rectangle greedily fills the Host.
import { StyleSheet } from "react-native";

import { SwiftUIHost } from "../../infra/swift-ui-host/SwiftUIHost.tsx";

export type GlassBackdropShape = "capsule" | "circle" | { readonly cornerRadius: number };

interface GlassBackdropProps {
  readonly shape: GlassBackdropShape;
}

export function GlassBackdrop({ shape }: GlassBackdropProps) {
  return (
    <SwiftUIHost pointerEvents="none" style={StyleSheet.absoluteFill}>
      <Rectangle
        modifiers={[
          foregroundStyle("clear"),
          typeof shape === "string"
            ? glassEffect({ glass: { variant: "regular" }, shape })
            : glassEffect({
                glass: { variant: "regular" },
                shape: "roundedRectangle",
                cornerRadius: shape.cornerRadius,
              }),
        ]}
      />
    </SwiftUIHost>
  );
}
