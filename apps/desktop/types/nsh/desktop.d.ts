import type { JSX } from "./index.d.ts";

export interface WindowProps {
  id: string;
  title?: string;
  children?: JSX.Children | (() => JSX.Element);
}

export function Window(props: WindowProps): JSX.Element;
