// Single gateway for virtualized lists: the only list primitive export in `apps/mobile`.
// NativeWind pre-registers className->style mappings only for core RN components, not FlashList, so we register it once here;
// co-locating registration with the export guarantees callers always run it before using the component.
import { FlashList as BareFlashList } from "@shopify/flash-list";
import { remapProps } from "nativewind";

remapProps(BareFlashList, {
  className: "style",
  contentContainerClassName: "contentContainerStyle",
  ListHeaderComponentClassName: "ListHeaderComponentStyle",
  ListFooterComponentClassName: "ListFooterComponentStyle",
});

export const FlashList = BareFlashList;
export type { FlashListProps, FlashListRef, ListRenderItemInfo } from "@shopify/flash-list";
