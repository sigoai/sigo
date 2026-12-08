// iOS numeric keyboards (number-pad / decimal-pad / phone-pad / numeric) have no return key and no
// "tap outside to dismiss" path. RN's built-in workaround is `inputAccessoryViewButtonLabel`: when non-empty,
// Fabric attaches a built-in "Done" bar to these keyboards whose button only calls `endEditing` (blur + onSubmitEditing)
// without touching value.
// Note: Do not just set `returnKeyType="done"`; that goes through RN's internal `returnKeyTypeToString` and outputs
// hardcoded English instead of following the app language.
import type { TextInputProps } from "react-native";

const NUMBER_PAD_KEYBOARD_TYPES = new Set<TextInputProps["keyboardType"]>([
  "numeric",
  "number-pad",
  "decimal-pad",
  "phone-pad",
  "numbers-and-punctuation",
]);

const NUMBER_PAD_INPUT_MODES = new Set<TextInputProps["inputMode"]>(["decimal", "numeric"]);

/** Returns the "Done" label for numeric keyboards, or `undefined` otherwise (non-numeric inputs get no bar and zero behavior change). */
export function numericDoneLabel(
  inputMode?: TextInputProps["inputMode"],
  keyboardType?: TextInputProps["keyboardType"],
): string | undefined {
  const isNumberPad =
    NUMBER_PAD_INPUT_MODES.has(inputMode) || NUMBER_PAD_KEYBOARD_TYPES.has(keyboardType);
  return isNumberPad ? "Done" : undefined;
}
