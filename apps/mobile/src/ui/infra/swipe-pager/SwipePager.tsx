// Horizontal swipe pager body filling its parent container: for pages that contain virtualized long lists with no natural height.
// Does not render tab headers; callers invoke `useSwipeTabsPager`, feed `position` to the indicator bar, and pass the binding here.
import { useState, type ReactNode, type RefObject } from "react";
import { View } from "react-native";
import type PagerView from "react-native-pager-view";

import { AnimatedPagerView } from "./animatedPagerView.ts";
import { isPageMounted } from "./tabPagerMath.ts";
import type { SwipeTabsPagerBinding } from "./useSwipeTabsPager.ts";

const PAGER_STYLE = { flex: 1 } as const;
const PAGE_STYLE = { flex: 1 } as const;

export function SwipePager<Value extends string>({
  values,
  binding,
  pagerRef,
  renderPage,
  testID,
}: {
  readonly values: readonly Value[];
  readonly binding: SwipeTabsPagerBinding;
  readonly pagerRef: RefObject<PagerView | null>;
  readonly renderPage: (value: Value) => ReactNode;
  readonly testID?: string;
}) {
  const { selectedIndex, onPageScroll, onPageSelected } = binding;
  // `initialPage` only applies on the first frame; subsequent switches use `setPage`, and remounts fall back to the selected page.
  const [initialPage] = useState(selectedIndex);
  return (
    <AnimatedPagerView
      ref={pagerRef}
      style={PAGER_STYLE}
      initialPage={initialPage}
      {...(onPageScroll === undefined ? {} : { onPageScroll })}
      onPageSelected={onPageSelected}
      {...(testID === undefined ? {} : { testID: `${testID}-pager` })}
    >
      {values.map((value, index) => (
        <View key={value} collapsable={false}>
          {isPageMounted(index, selectedIndex) ? (
            <View
              style={PAGE_STYLE}
              testID={testID === undefined ? undefined : `${testID}-page-${value}`}
              accessibilityElementsHidden={index !== selectedIndex}
              importantForAccessibility={index === selectedIndex ? "auto" : "no-hide-descendants"}
            >
              {renderPage(value)}
            </View>
          ) : null}
        </View>
      ))}
    </AnimatedPagerView>
  );
}
