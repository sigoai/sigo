export type Accessor<T> = () => T;

export interface Signal<T> {
  (): T;
  set(value: T): void;
  update(updater: (current: T) => T): void;
}

export interface AnimatedSpringConfig {
  readonly stiffness: number;
  readonly damping: number;
}

export interface AnimatedValue {
  set(value: number): void;
  spring(target: number, config?: AnimatedSpringConfig): void;
}

export function signal<T>(initial: T): Signal<T>;
export function computed<T>(fn: () => T): Accessor<T>;
export function effect(fn: () => void | (() => void)): () => void;
export function batch<T>(fn: () => T): T;
export function cleanup(fn: () => void): void;
export function createAnimatedValue(initial: number): AnimatedValue;
export function reduceMotion(): boolean;
export function mount(root: () => JSX.Element): () => void;

export interface KeyBindingOptions {
  readonly when?: "always" | "notEditing";
  readonly repeat?: boolean;
  readonly passThrough?: boolean;
  readonly forFocus?: boolean;
  readonly overFocused?: boolean | "pointer";
  readonly scope?: "app" | "window";
}

export interface Keymap {
  bind(
    keystroke: string,
    handler: (event: { keystroke: string }) => void,
    options?: KeyBindingOptions,
  ): () => void;
  bind(
    bindings: Record<string, (event: { keystroke: string }) => void>,
    options?: KeyBindingOptions,
  ): () => void;
  label(keystroke: string): string;
}

export declare const keymap: Keymap;

export interface Modifiers {
  readonly shift: boolean;
  readonly control: boolean;
  readonly alt: boolean;
  readonly platform: boolean;
  readonly altGraph?: boolean;
}

export interface KeyEvent {
  readonly key: string;
  readonly code: string;
  readonly modifiers: Modifiers;
  readonly repeat: boolean;
  readonly defaultPrevented: boolean;
  readonly timestamp: number;
  readonly cancelled: boolean;
  readonly isComposing: boolean;
}

export const Clipboard: {
  readText(): Promise<string>;
  writeText(text: string): Promise<void>;
};

export const Storage: {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
  keys(): Promise<string[]>;
};

export interface ViewStyle {
  readonly flex?: number;
  readonly flexDirection?: "row" | "column";
  readonly width?: number | string | AnimatedValue;
  readonly height?: number | string | AnimatedValue;
  readonly minWidth?: number;
  readonly minHeight?: number;
  readonly maxHeight?: number;
  readonly paddingLeft?: number;
  readonly backgroundColor?: string;
  readonly borderColor?: string;
  readonly borderWidth?: number;
  readonly borderTopWidth?: number;
  readonly borderBottomWidth?: number;
  readonly borderRadius?: number;
  readonly fontSize?: number;
  readonly color?: string;
  readonly opacity?: number | AnimatedValue;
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
  focusable?: boolean;
  accessibilityLabel?: string;
  onPress?: () => void | Promise<void>;
  onFocus?: () => void;
  onBlur?: () => void;
  onKeyDown?: (event: KeyEvent) => void;
  onKeyUp?: (event: KeyEvent) => void;
  selectable?: boolean;
  onSelectionChange?: (event: { text: string }) => void;
  children?: JSX.Children;
}

export interface TextStyle {
  readonly color?: string;
  readonly fontSize?: number;
  readonly lineHeight?: number;
}

export interface TextProps {
  id?: string;
  testID?: string;
  class?: string;
  style?: TextStyle;
  role?: string;
  children?: JSX.Children;
}

export interface ListRef {
  scrollToEnd(options?: { animated?: boolean }): void;
}

export interface ListProps<T> {
  readonly each: readonly T[];
  readonly keyExtractor?: (item: T, index: number) => string;
  readonly estimatedItemSize?: number;
  readonly initialScrollAtEnd?: boolean;
  readonly selectable?: boolean;
  readonly onSelectionChange?: (event: { text: string }) => void;
  readonly onLoadMoreAtStart?: () => void;
  readonly header?: () => JSX.Child;
  readonly empty?: () => JSX.Child;
  readonly ref?: ListRef | ((node: ListRef) => void);
  readonly testID?: string;
  readonly style?: ViewStyle;
  readonly children: (item: Accessor<T>, index: Accessor<number>) => JSX.Element;
}

export function List<T>(props: ListProps<T>): JSX.Element;
export function View(props: ViewProps): JSX.Element;
export function Text(props: TextProps): JSX.Element;

export namespace JSX {
  export type Element = object;
  export type ChildValue = Element | string | number | boolean | null | undefined;
  export type Child = ChildValue | Accessor<ChildValue>;
  export type Children = Child | readonly Child[];
}
