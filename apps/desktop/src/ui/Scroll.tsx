import {
  List as NshList,
  Scroll as NshScroll,
  type JSX,
  type ListProps as NshListProps,
  type ListRef,
  type ScrollProps as NshScrollProps,
} from "nsh";

export interface ScrollProps {
  horizontal?: boolean;
  /** Length in points of the soft fading edge mask along the scroll axis (e.g. 24 for TabBar). */
  fadingEdgeLength?: number;
  /** Enables smooth wheel scrolling on macOS trackpads and mice (defaults to true). */
  smoothWheel?: boolean;
  showsIndicators?: boolean;
  class?: string;
  contentClass?: string;
  testID?: string;
  onScroll?: NshScrollProps["onScroll"];
  children?: JSX.Element;
}

/**
 * Scroll container wrapping `nsh` `Scroll` with `fadingEdgeLength` and `smoothWheel` defaults.
 */
export function Scroll(props: ScrollProps) {
  return (
    <NshScroll
      smoothWheel={props.smoothWheel ?? true}
      {...(props.horizontal !== undefined && { horizontal: props.horizontal })}
      {...(props.fadingEdgeLength !== undefined && {
        fadingEdgeLength: props.fadingEdgeLength,
      })}
      {...(props.showsIndicators !== undefined && {
        showsScrollIndicator: props.showsIndicators,
      })}
      {...(props.class !== undefined && { class: props.class })}
      {...(props.contentClass !== undefined && { contentClass: props.contentClass })}
      {...(props.testID !== undefined && { testID: props.testID })}
      {...(props.onScroll !== undefined && { onScroll: props.onScroll })}
    >
      {props.children}
    </NshScroll>
  );
}

export interface ListProps<T> {
  each: NshListProps<T>["each"];
  keyExtractor?: (item: T, index: number) => string;
  estimatedItemSize?: number;
  horizontal?: boolean;
  header?: NshListProps<T>["header"];
  footer?: NshListProps<T>["footer"];
  empty?: NshListProps<T>["empty"];
  separator?: NshListProps<T>["separator"];
  class?: string;
  testID?: string;
  children: NshListProps<T>["children"];
  ref?: (list: ListRef) => void;
}

/**
 * Virtualized list wrapping `nsh` `List`.
 * Discipline: never create reactive signals inside a virtualized `List` row renderer.
 */
export function List<T>(props: ListProps<T>) {
  return (
    <NshList
      each={props.each}
      {...(props.ref !== undefined && { ref: props.ref })}
      {...(props.keyExtractor !== undefined && { keyExtractor: props.keyExtractor })}
      {...(props.estimatedItemSize !== undefined && {
        estimatedItemSize: props.estimatedItemSize,
      })}
      {...(props.horizontal !== undefined && { horizontal: props.horizontal })}
      {...(props.header !== undefined && { header: props.header })}
      {...(props.footer !== undefined && { footer: props.footer })}
      {...(props.empty !== undefined && { empty: props.empty })}
      {...(props.separator !== undefined && { separator: props.separator })}
      {...(props.class !== undefined && { class: props.class })}
      {...(props.testID !== undefined && { testID: props.testID })}
    >
      {props.children}
    </NshList>
  );
}
