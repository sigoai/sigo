// Scroll container portal inside a native sheet: the sole scroll container for short content, forms, and short lists.
// Inside `<Sheet>`, it claims itself as the native sheet's scrollable -- nested scrolling, pull-to-dismiss handoff,
// auto-height measurement, and scrolling to focused inputs on keyboard open all rely on this claim. Outside a native sheet, it acts as a plain ScrollView.
import { ScrollView, View, type ScrollViewInstance, type ScrollViewProps } from "react-native";

import { SHEET_HEADER_HEIGHT_PX } from "./nativeSheetMetrics.ts";
import { useSheetScope } from "./sheetScope.ts";
import { useClaimSheetScrollable } from "./useClaimSheetScrollable.ts";

export interface SheetScrollViewProps extends ScrollViewProps {
  /** Pass when placed immediately after `SheetHeader`: extends the scroll area under the floating header and pads the top by the same height. */
  readonly underHeader?: boolean;
}

const UNDER_HEADER_INDICATOR_INSETS = { top: SHEET_HEADER_HEIGHT_PX } as const;
const HEADER_SPACER_STYLE = { height: SHEET_HEADER_HEIGHT_PX } as const;

export function SheetScrollView({ underHeader = false, children, ...props }: SheetScrollViewProps) {
  const ref = useClaimSheetScrollable<ScrollViewInstance>(true);
  const inSheet = useSheetScope() !== null;
  const extend = underHeader && inSheet;
  if (!extend)
    return (
      <ScrollView keyboardShouldPersistTaps="handled" {...props} ref={ref}>
        {children}
      </ScrollView>
    );
  const maxHeight = maxHeightOf(props.style);
  const underHeaderStyle = {
    marginTop: -SHEET_HEADER_HEIGHT_PX,
    ...(typeof maxHeight === "number" && { maxHeight: maxHeight + SHEET_HEADER_HEIGHT_PX }),
  };
  return (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      scrollIndicatorInsets={UNDER_HEADER_INDICATOR_INSETS}
      {...props}
      style={[props.style, underHeaderStyle]}
      ref={ref}
    >
      <View style={HEADER_SPACER_STYLE} />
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
