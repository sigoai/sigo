import {
  List as NshList,
  Scroll as NshScroll,
  type JSX,
  type ListContentStyle,
  type ListProps as NshListProps,
  type ListRef,
  type ScrollProps as NshScrollProps,
} from "nsh";
import { Scrollbar } from "nsh/base";

/**
 * The one scroll bar of the app (`Scrollbar.dc.html`, decision 0195), for every scroll view and
 * list: a capsule over the content that takes no room. What scrolls reaches the edge of its card,
 * so the bar is 2px from it, and the content keeps its own padding.
 */
Scrollbar.setTheme({
  mode: "hover",
  motion: { idle: 1000, enter: 120, exit: 240 },
  vertical: {
    class: "group absolute inset-y-0 right-0 w-2.5 py-0.5 pr-0.5 items-end",
    thumbClass:
      "w-1.5 rounded-full bg-fill-scrollbar group-hover:w-2 group-hover:bg-fill-scrollbar-hover",
  },
  horizontal: {
    class: "group absolute inset-x-0 bottom-0 h-2.5 px-0.5 pb-0.5 flex-row items-end",
    thumbClass:
      "h-1.5 rounded-full bg-fill-scrollbar group-hover:h-2 group-hover:bg-fill-scrollbar-hover",
  },
});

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
  /** Room between the rows and the edges, which the scroll bar does not keep. */
  contentStyle?: ListContentStyle;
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
      {...(props.contentStyle !== undefined && { contentStyle: props.contentStyle })}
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
