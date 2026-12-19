import type { JSX, TextStyle, ViewStyle } from "./index.d.ts";

export interface InputProps {
  readonly testID?: string;
  readonly value?: string;
  readonly defaultValue?: string;
  readonly placeholder?: string;
  readonly autoFocus?: boolean;
  readonly multiline?: boolean;
  readonly submitBehavior?: "submit" | "blurAndSubmit" | "newline";
  readonly class?: string;
  readonly style?: ViewStyle;
  readonly onChange?: (event: { value: string }) => void;
  readonly onSubmit?: (event: { text: string }) => void;
  readonly onKeyPress?: (event: { key: string }) => void;
}

export interface TextViewProps {
  readonly markdown?: string | null;
  readonly options?: { readonly streaming?: boolean };
  readonly selectable?: boolean;
  readonly codeBlockScrollbar?: boolean;
  readonly codeBlockActions?: readonly { readonly id: string; readonly label: string }[];
  readonly styles?: Record<string, TextStyle & ViewStyle>;
}

export interface DiffViewProps {
  readonly patch?: string | null;
  readonly layout?: "unified" | "split";
  readonly indicators?: "classic" | "bars" | "none";
  readonly style?: ViewStyle;
}

export function Input(props: InputProps): JSX.Element;
export function TextView(props: TextViewProps): JSX.Element;
export function DiffView(props: DiffViewProps): JSX.Element;
