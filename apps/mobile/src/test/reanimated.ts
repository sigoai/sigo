/** Test double factory for `react-native-reanimated`: each test file calls `vi.mock` and then `await import` on this module. */
import { useState } from "react";

type SharedValue<T> = { value: T; set: (next: T) => void };

export function createReanimatedMock(options: { sharedValue?: "writable" | "frozen" } = {}) {
  const mode = options.sharedValue ?? "writable";
  const useSharedValue =
    mode === "frozen"
      ? <T>(initial: T): SharedValue<T> =>
          useState<SharedValue<T>>(() => ({ value: initial, set: () => undefined }))[0]
      : <T>(initial: T): SharedValue<T> =>
          useState<SharedValue<T>>(() => {
            const shared: SharedValue<T> = {
              value: initial,
              set: (next: T) => {
                shared.value = next;
              },
            };
            return shared;
          })[0];

  const evaluate = (read: () => object) => ({ read });

  return {
    default: {
      View: "AnimatedView",
      Text: "AnimatedText",
      createAnimatedComponent: (component: unknown) => component,
    },
    FadeIn: { duration: () => "FadeIn" },
    FadeOut: { duration: () => "FadeOut" },
    LinearTransition: { duration: () => ({ easing: () => "LinearTransition" }) },
    LayoutAnimationConfig: ({ children }: { children?: unknown }) => children,
    css: { keyframes: (definitions: object) => ({ keyframes: definitions }) },
    cubicBezier: () => "cubicBezier",
    Easing: { bezier: () => "bezier" },
    ReduceMotion: { System: "system" },
    steps: (count: number) => `steps(${count})`,
    useAnimatedStyle: evaluate,
    // Read-through: each read recomputes from the shared values it derives from.
    useDerivedValue: <T>(derive: () => T) => ({
      get value() {
        return derive();
      },
    }),
    useEvent: (handler: unknown) => handler,
    useReducedMotion: () => false,
    useSharedValue,
    withTiming: (target: number) => target,
  };
}
