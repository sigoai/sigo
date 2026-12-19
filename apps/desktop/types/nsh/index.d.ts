export type Accessor<T> = () => T;

export interface Signal<T> {
  (): T;
  set(value: T): void;
  update(updater: (current: T) => T): void;
}

export function signal<T>(initial: T): Signal<T>;
export function computed<T>(fn: () => T): Accessor<T>;
export function effect(fn: () => void | (() => void)): () => void;
export function mount(root: () => JSX.Element): () => void;

export interface ViewStyle {
  readonly flex?: number;
  readonly flexDirection?: "row" | "column";
  readonly width?: number | string;
  readonly height?: number | string;
  readonly backgroundColor?: string;
  readonly borderColor?: string;
  readonly visibility?: "visible" | "hidden";
  readonly pointerEvents?: "auto" | "none";
}

export interface NativeComponentRef {
  command(name: string, args?: Record<string, unknown>): void;
}

export interface NativeComponentSpec<P extends Record<string, unknown> = Record<string, unknown>> {
  readonly props?: readonly (keyof P & string)[];
  readonly events?: readonly string[];
}

export function nativeComponent<P extends Record<string, unknown>>(
  name: string,
  spec?: NativeComponentSpec<P>,
): (
  props: P & {
    readonly ref?: NativeComponentRef | ((ref: NativeComponentRef) => void);
    readonly class?: string;
    readonly style?: ViewStyle;
    readonly testID?: string;
  },
) => JSX.Element;

export interface ViewProps {
  id?: string;
  testID?: string;
  class?: string;
  style?: ViewStyle;
  role?: string;
  onPress?: () => void | Promise<void>;
  children?: JSX.Children;
}

export interface TextProps {
  id?: string;
  testID?: string;
  class?: string;
  role?: string;
  children?: JSX.Children;
}

export function View(props: ViewProps): JSX.Element;
export function Text(props: TextProps): JSX.Element;

export namespace JSX {
  export type Element = object;
  export type ChildValue = Element | string | number | boolean | null | undefined;
  export type Child = ChildValue | Accessor<ChildValue>;
  export type Children = Child | readonly Child[];
}
