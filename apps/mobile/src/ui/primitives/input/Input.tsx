// Text input primitive (Sigo's Berth `Input`) -- the only raw TextInput wrapper in the repo.
//
// Tightens raw `TextInput` in only two places:
//   1. `placeholderTextColor` is closed: sourced once from theme so consumers never hardcode it.
//   2. `accessibilityLabel` is required: inputs often have only a border and no visible label, so without it screen readers only read the current value.
// Keyboard avoidance belongs to the container layer (`FormScrollView`); this primitive registers nothing.
import type { Ref } from "react";
import { TextInput, type TextInputInstance, type TextInputProps } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { numericDoneLabel } from "./numericKeyboardAccessory.ts";

export interface InputProps extends Omit<
  TextInputProps,
  "accessibilityLabel" | "placeholderTextColor"
> {
  /** Required: inputs usually lack a visible label, so without it screen readers only read the current value. */
  readonly accessibilityLabel: string;
  /** Ref to the underlying TextInput so forms can focus programmatically on submit validation failure. */
  readonly inputRef?: Ref<TextInputInstance>;
}

export function Input({ accessibilityLabel, inputRef, ...rest }: InputProps) {
  const colors = useThemeColors();
  const doneLabel = numericDoneLabel(rest.inputMode, rest.keyboardType);
  return (
    <TextInput
      ref={inputRef}
      accessibilityLabel={accessibilityLabel}
      placeholderTextColor={colors.fgSubtle}
      // Caret and selection use `--fill-primary` (neutral) so brand color does not bleed into inputs.
      selectionColor={colors.fillPrimary}
      {...(doneLabel === undefined ? {} : { inputAccessoryViewButtonLabel: doneLabel })}
      {...rest}
    />
  );
}
