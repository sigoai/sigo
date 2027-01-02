// Scroll container portal inside a native sheet: the sole scroll container for short content, forms, and short lists.
// Inside `<Sheet>`, it claims itself as the native sheet's scrollable -- nested scrolling, pull-to-dismiss handoff,
// auto-height measurement, and scrolling to focused inputs on keyboard open all rely on this claim. Outside a native sheet, it acts as a plain ScrollView.
import { useImperativeHandle, type Ref } from "react";
import { ScrollView, View, type ScrollViewInstance, type ScrollViewProps } from "react-native";

import { SHEET_HEADER_HEIGHT_PX } from "./nativeSheetMetrics.ts";
import { useSheetScope } from "./sheetScope.ts";
import { useClaimSheetScrollable } from "./useClaimSheetScrollable.ts";

export interface SheetScrollViewProps extends ScrollViewProps {
  /** Pass when placed immediately after `SheetHeader`: extends the scroll area under the floating header and pads the top by the same height. */
  readonly underHeader?: boolean;
  /** For content that brings a part of itself into view. */
  readonly scroller?: Ref<ScrollViewInstance>;
}

export function SheetScrollView({
  underHeader = false,
  scroller,
  children,
  ...props
}: SheetScrollViewProps) {
  const ref = useClaimSheetScrollable<ScrollViewInstance>(true);
  useImperativeHandle(scroller, () => ref.current!, [ref]);
  const scope = useSheetScope();
  if (!underHeader || scope === null)
    return (
      <ScrollView keyboardShouldPersistTaps="handled" {...props} ref={ref}>
        {children}
      </ScrollView>
    );
  const header = SHEET_HEADER_HEIGHT_PX + scope.grabberRoom;
  const maxHeight = maxHeightOf(props.style);
  const underHeaderStyle = {
    marginTop: -header,
    ...(typeof maxHeight === "number" && { maxHeight: maxHeight + header }),
  };
  return (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      scrollIndicatorInsets={{ top: header }}
      {...props}
      style={[props.style, underHeaderStyle]}
      ref={ref}
    >
      <View style={{ height: header }} />
      {children}
    </ScrollView>
  );
}

/** Effective numeric `maxHeight` from style (object or nested array, later entries override earlier ones). */
function maxHeightOf(style: ScrollViewProps["style"]): number | undefined {
  if (Array.isArray(style))
    return style.reduce<number | undefined>(
      (found, item: ScrollViewProps["style"]) => maxHeightOf(item) ?? found,
      undefined,
    );
  if (typeof style !== "object" || style === null) return undefined;
  const { maxHeight } = style as { readonly maxHeight?: unknown };
  return typeof maxHeight === "number" ? maxHeight : undefined;
}
