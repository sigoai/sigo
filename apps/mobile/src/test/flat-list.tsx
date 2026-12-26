import { createElement, Fragment, useImperativeHandle, type ReactNode, type Ref } from "react";
import type { ViewStyle } from "react-native";

/** A `FlatList` that draws every row, for tests that render to host elements. */
export function FlatListMock<Item>({
  ref,
  data,
  renderItem,
  keyExtractor,
  maintainVisibleContentPosition,
  style,
}: {
  readonly ref?: Ref<{ readonly scrollToOffset: () => void }>;
  readonly data: readonly Item[];
  readonly renderItem: (row: { readonly item: Item }) => ReactNode;
  readonly keyExtractor: (item: Item) => string;
  readonly maintainVisibleContentPosition?: { readonly minIndexForVisible: number };
  readonly style?: ViewStyle;
}) {
  useImperativeHandle(ref, () => ({ scrollToOffset: () => undefined }));
  return createElement(
    "FlatList",
    { maintainVisibleContentPosition, style },
    data.map((item) => <Fragment key={keyExtractor(item)}>{renderItem({ item })}</Fragment>),
  );
}
