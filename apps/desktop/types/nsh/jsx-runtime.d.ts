import type { JSX as NshJsx } from "./index.d.ts";

export namespace JSX {
  export type Element = NshJsx.Element;
  export type ElementType = (props: never) => Element | null;
  export interface ElementChildrenAttribute {
    children: {};
  }
}

export function jsx(type: unknown, props: unknown, key?: unknown): JSX.Element;
export function jsxs(type: unknown, props: unknown, key?: unknown): JSX.Element;
export function Fragment(props: { children?: NshJsx.Children }): JSX.Element;
