import type { JSX, ViewStyle } from "./index.d.ts";

export interface InputProps {
  readonly value?: string;
  readonly defaultValue?: string;
  readonly placeholder?: string;
  readonly autoFocus?: boolean;
  readonly submitBehavior?: "submit" | "blurAndSubmit" | "newline";
  readonly class?: string;
  readonly style?: ViewStyle;
  readonly onChange?: (event: { value: string }) => void;
  readonly onSubmit?: (event: { text: string }) => void;
  readonly onKeyPress?: (event: { key: string }) => void;
}

export function Input(props: InputProps): JSX.Element;
