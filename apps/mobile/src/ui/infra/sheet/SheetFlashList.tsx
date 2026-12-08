// Virtualized long-list portal inside a native sheet (for `<Sheet size="large">`).
// FlashList v2's ref exposes `getNativeScrollRef()`; once claimed as the native sheet's scrollable,
// pulling down at the top dismisses the sheet. Bottom safe area is handled natively via `contentInsetAdjustment="automatic"`.
import { FlashList, type FlashListProps, type FlashListRef } from "../flash-list/FlashList.ts";
import { useClaimSheetScrollable } from "./useClaimSheetScrollable.ts";

export interface SheetFlashListProps<T> extends FlashListProps<T> {
  /**
   * Whether this list is the native sheet's active scrollable (default `true`). In a horizontal swipe pager
   * with one list per page, pass `true` only for the active page: native hands off only one scrollable at a time,
   * and claiming an adjacent page causes pull-to-dismiss to track the wrong list.
   */
  readonly sheetScrollable?: boolean;
}

export function SheetFlashList<T>({ sheetScrollable = true, ...props }: SheetFlashListProps<T>) {
  const ref = useClaimSheetScrollable<FlashListRef<T>>(sheetScrollable);
  return <FlashList keyboardShouldPersistTaps="handled" {...props} ref={ref} />;
}
