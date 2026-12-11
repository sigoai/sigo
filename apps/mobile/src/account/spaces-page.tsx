// Phone Spaces tab page (SIGO-660, design decision 0125, board IOSSpaces): hosts the Spaces screens under a pinned
// native navigation bar with a large `Spaces` title, a trailing Settings gear, and the system navigation bar search
// field that collapses with the title. Typing searches terminals and computers like the iPad sidebar
// ("Jump to terminal or Space") and shows the results in place of the list; cancelling restores the list.
//
// The Spaces screens (`ComputersScreen`, `ComputerScreen` states, `SpaceList`, `SpaceDetail`, `DeviceConfirmScreen`)
// scroll in `SpacesScrollView` (`spaces-scroll.tsx`), which picks up this page's scroll props so the system insets
// drive large-title collapse and the Android top app bar elevates once scrolled.
import type { TerminalReference } from "@sigo/terminals/contract";
import { useState, type ReactNode } from "react";
import { StyleSheet, View, type ScrollViewProps } from "react-native";

import type { ComputerInbox } from "../inbox/account-inbox-feed.ts";
import type { PageHeader } from "../page-header/page-header.ts";
import { PageStack } from "../page-header/page-stack.tsx";
import { usePageScrolled } from "../page-header/use-page-scrolled.ts";
import { SidebarSearchResults } from "../split/sidebar-search-results.tsx";
import { searchSidebar } from "../split/sidebar-search.ts";
import type { TerminalPlace } from "../terminal-link.ts";
import { HomeTabBottomInsetContext } from "../ui/patterns/home-tab-bar/homeTabContext.ts";
import { SpacesScrollContext } from "./spaces-scroll.tsx";

export function SpacesPage({
  inboxes,
  onSettings,
  onOpenTerminal,
  onOpenComputer,
  back,
  children,
}: {
  readonly inboxes: readonly ComputerInbox[];
  readonly onSettings: () => void;
  readonly onOpenTerminal: (
    reference: TerminalReference,
    title: string,
    place?: TerminalPlace,
  ) => void;
  readonly onOpenComputer: (computer: { id: string; name: string }) => void;
  /** In-tab back (e.g. `My computers` from an opened computer), shown as the leading bar item. */
  readonly back?: { readonly title: string; readonly onPress: () => void } | undefined;
  readonly children: ReactNode;
}) {
  const [query, setQuery] = useState("");
  const { scrolled, scrollProps } = usePageScrolled();
  const searching = query.trim() !== "";
  const header: PageHeader = {
    title: "Spaces",
    titleMode: "large",
    ...(back !== undefined && {
      left: [
        {
          kind: "button",
          icon: "chevron-back",
          title: back.title,
          accessibilityLabel: back.title,
          onPress: back.onPress,
          testID: "spaces-back",
        },
      ],
    }),
    right: [
      {
        kind: "button",
        icon: "settings-outline",
        accessibilityLabel: "Settings",
        onPress: onSettings,
        testID: "spaces-settings",
      },
    ],
    search: { placeholder: "Search", onChangeText: setQuery, onCancel: () => setQuery("") },
    scrolled,
  };
  const pageScroll: ScrollViewProps = {
    // System insets cover the pinned bar, status bar, and tab bar, and drive large-title collapse.
    contentInsetAdjustmentBehavior: "automatic",
    ...scrollProps,
  };
  return (
    <PageStack header={header}>
      {/* The system insets already include the tab bar, so FormScrollView adds no extra tab spacer. */}
      <HomeTabBottomInsetContext value={0}>
        <SpacesScrollContext value={pageScroll}>
          {/* Results come first so they are the bar's tracked ScrollView while searching. */}
          {searching && (
            <SidebarSearchResults
              result={searchSidebar(inboxes, query)}
              scrollProps={pageScroll}
              onOpenTerminal={(reference, title, place) => {
                setQuery("");
                onOpenTerminal(reference, title, place);
              }}
              onOpenComputer={(computer) => {
                setQuery("");
                onOpenComputer(computer);
              }}
            />
          )}
          {/* The list stays mounted while searching so opened computers and Spaces keep their state. */}
          <View style={searching ? styles.hidden : styles.fill}>{children}</View>
        </SpacesScrollContext>
      </HomeTabBottomInsetContext>
    </PageStack>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 }, hidden: { display: "none" } });
