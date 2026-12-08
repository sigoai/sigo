import { useMobilePlatform } from "./themeState.ts";
import { typeRamps } from "./typeRamp.generated.ts";

export type TypeRamp = (typeof typeRamps)["ios"] | (typeof typeRamps)["android"];

/**
 * Type ramp for RN style consumers: identical semantic names on both platforms, projected by OS (iOS = Apple text styles,
 * Android = M3 type scale). `text-<tier>` in className reads the same source in tailwind.config.js via NATIVEWIND_OS.
 */
export function useTypeRamp(): TypeRamp {
  return typeRamps[useMobilePlatform()];
}
