import { Fragment, useImperativeHandle, type ReactNode, type Ref } from "react";

/** A `FlatList` that draws every row, for tests that render to host elements. */
export function FlatListMock<Item>({
  ref,
  data,
  renderItem,
  keyExtractor,
}: {
  readonly ref?: Ref<{ readonly scrollToOffset: () => void }>;
  readonly data: readonly Item[];
  readonly renderItem: (row: { readonly item: Item }) => ReactNode;
  readonly keyExtractor: (item: Item) => string;
}) {
  useImperativeHandle(ref, () => ({ scrollToOffset: () => undefined }));
  return data.map((item) => <Fragment key={keyExtractor(item)}>{renderItem({ item })}</Fragment>);
}
