// Single-item native stack host for root tab pages (SIGO-658, design decision 0125): gives a tab page its own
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
import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ScreenStack, ScreenStackItem } from "react-native-screens";

import { useNativeHeaderConfig } from "./native-header-config.tsx";
import type { PageHeader } from "./page-header.ts";

export function PageStack({
  header,
  children,
}: {
  readonly header?: PageHeader | undefined;
  readonly children: ReactNode;
}) {
  const headerConfig = useNativeHeaderConfig(header);
  const insets = useSafeAreaInsets();
  return (
    <ScreenStack style={styles.fill}>
      <ScreenStackItem
        screenId="page"
        activityState={2}
        style={StyleSheet.absoluteFill}
        headerConfig={headerConfig}
        gestureEnabled={false}
        fullScreenSwipeEnabled={false}
      >
        {header === undefined ? (
          <View style={[styles.fill, { paddingTop: insets.top }]}>{children}</View>
        ) : (
          children
        )}
      </ScreenStackItem>
    </ScreenStack>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
