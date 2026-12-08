// Liquid Glass backdrop (Android / iOS < 26 fallback): solid `float` surface filling the parent behind child nodes.
// iOS 26+ resolves `GlassBackdrop.ios.tsx` via Metro for real SwiftUI glass. Parent provides size, corner radius, and content;
// this component only renders the material and ignores touches. Use only on controls and navigation layers, never content layers.
import { StyleSheet, View } from "react-native";

export type GlassBackdropShape = "capsule" | "circle" | { readonly cornerRadius: number };

interface GlassBackdropProps {
  readonly shape: GlassBackdropShape;
}

export function GlassBackdrop({ shape }: GlassBackdropProps) {
  const borderRadius = typeof shape === "string" ? 999 : Math.max(0, shape.cornerRadius);
  return (
    <View
      pointerEvents="none"
      className="absolute inset-0 bg-surface-float"
      style={[StyleSheet.absoluteFill, { borderRadius }]}
    />
  );
}
