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

export interface ViewProps {
  id?: string;
  testID?: string;
  class?: string;
  role?: string;
  onPress?: () => void | Promise<void>;
  children?: JSX.Children;
}

export interface TextProps {
  id?: string;
  testID?: string;
  class?: string;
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
