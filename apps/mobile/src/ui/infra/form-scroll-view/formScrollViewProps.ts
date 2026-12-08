// Shared contract for FormScrollView across platforms.
// Keyboard avoidance: iOS uses RN's native `automaticallyAdjustKeyboardInsets`; Android relies on
// window `adjustResize` and shell KeyboardAvoidingView (Sigo does not install react-native-keyboard-controller).
import type { ComponentRef, Ref } from "react";
import type { ScrollView, ScrollViewProps } from "react-native";

/** Breathing space between the focused input and the keyboard top edge (kept for Berth contract compatibility; unused here). */
export const KEYBOARD_BOTTOM_OFFSET = 16;

/** Imperative handle for the underlying `ScrollView` (`scrollTo`). */
export type FormScrollViewRef = ComponentRef<typeof ScrollView>;

export type FormScrollViewProps = ScrollViewProps & {
  readonly className?: string;
  readonly contentContainerClassName?: string;
  /**
   * Bottom occlusion height outside the scroll container plus breathing room that would also be covered by the keyboard.
   * Kept for Berth public contract compatibility; Sigo has no keyboard-controller, and Android relies on the shell.
   */
  readonly bottomOffset?: number;
  /** In React 19 `ref` is a regular prop; declare it explicitly in the contract so readers know this component forwards ref. */
  readonly ref?: Ref<FormScrollViewRef>;
};
