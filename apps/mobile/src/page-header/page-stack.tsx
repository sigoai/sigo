// Single-item native stack host for root tab pages (SIGO-658, design decision 0126): gives a tab page its own
// UINavigationController / Android top app bar so the bar stays pinned while the page's ScrollView scrolls under it
// and the iOS large title collapses. Re-tapping the selected tab lets react-native-screens pop this stack to its root
// and scroll the first ScrollView to the top, expanding the large title again.
//
// Usage: the page wraps its main ScrollView (which must be the first descendant) and passes its `PageHeader`:
//   <PageStack header={{ title: "Inbox", titleMode: "large", right: [...] }}>
//     <ScrollView contentInsetAdjustmentBehavior="automatic">...</ScrollView>
//   </PageStack>
// Without a header the bar stays hidden and the host pads the status bar inset itself, so pages that have not
// adopted a native bar yet keep their in-content header layout.
//
// A PageStack is also a page header slot host (`page-header-slot.tsx`): pages inside it refine its header through
// `usePageHeader`. The iPad split columns (SIGO-663) rely on this: the shell declares each column's bar from the
// first frame and the sidebar / detail pages add their items, exactly as they do on the phone stack.
import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ScreenStack, ScreenStackItem } from "react-native-screens";

import { useNativeHeaderConfig } from "./native-header-config.tsx";
import { PageHeaderSlotProvider, usePageHeaderSlotHost } from "./page-header-slot.tsx";
import type { PageHeader } from "./page-header.ts";
import { useBarInset } from "./use-bar-inset.ts";

export function PageStack({
  header: declared,
  screenId = "page",
  children,
}: {
  readonly header?: PageHeader | undefined;
  /** Native screen id; distinguishes the iPad split columns. */
  readonly screenId?: string;
  readonly children: ReactNode;
}) {
  const { header, slots } = usePageHeaderSlotHost(declared);
  const headerConfig = useNativeHeaderConfig(header);
  const insets = useSafeAreaInsets();
  const { barInset, onHeaderHeightChange } = useBarInset(header);
  return (
    <ScreenStack style={styles.fill}>
      <ScreenStackItem
        screenId={screenId}
        activityState={2}
        style={StyleSheet.absoluteFill}
        headerConfig={headerConfig}
        gestureEnabled={false}
        fullScreenSwipeEnabled={false}
        onHeaderHeightChange={onHeaderHeightChange}
      >
        <PageHeaderSlotProvider
          slots={declared === undefined ? undefined : slots}
          barInset={barInset}
        >
          {declared === undefined ? (
            <View style={[styles.fill, { paddingTop: insets.top }]}>{children}</View>
          ) : (
            children
          )}
        </PageHeaderSlotProvider>
      </ScreenStackItem>
    </ScreenStack>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
