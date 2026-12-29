import { isAppleKeyboard } from "@sigo/keymap";
/** Whether the current browser runs on an Apple keyboard layout (used for Cmd vs Ctrl keycap hints). */
export const usesAppleKeyboard: boolean = isAppleKeyboard(
  typeof navigator === "undefined" ? "" : navigator.userAgent,
);

/** Returns true while an IME composition session is active (Decision 0041 / CJK preservation). */
export function isComposingKey(event: {
  readonly isComposing?: boolean | undefined;
  readonly keyCode?: number | undefined;
  readonly nativeEvent?: { readonly isComposing?: boolean; readonly keyCode?: number } | undefined;
}): boolean {
  const isComposing = event.isComposing ?? event.nativeEvent?.isComposing ?? false;
  const keyCode = event.keyCode ?? event.nativeEvent?.keyCode ?? 0;
  return isComposing || keyCode === 229;
}
