// Jump search shared by the phone Computers tab (SIGO-660) and the iPad sidebar (SIGO-663), design decision 0126: the
// system navigation bar search field filters terminals and computers across connected computers ("Jump to terminal
// or Space"). While it has input the results replace the page content, which stays mounted (hidden) so opened
// computers, Spaces, and Inbox filters keep their state; opening a result or cancelling clears the query.
import type { TerminalReference } from "@sigo/terminals/contract";
import { useState, type ReactNode } from "react";
import { StyleSheet, View, type ScrollViewProps } from "react-native";

import type { OpenedSpaceTarget } from "../account/computer-tree-section.tsx";
import type { IndexedSpace } from "../account/computers-home.tsx";
import type { ComputerInbox } from "../inbox/account-inbox-feed.ts";
import type { PageHeaderSearch } from "../page-header/page-header.ts";
import type { TerminalPlace } from "../terminal-link.ts";
import { SidebarSearchResults } from "./sidebar-search-results.tsx";
import { searchSidebar } from "./sidebar-search.ts";

export interface JumpSearch {
  readonly query: string;
  /** The page header's `search` field. */
  readonly search: PageHeaderSearch;
  readonly clear: () => void;
}

export function useJumpSearch(placeholder: string): JumpSearch {
  const [query, setQuery] = useState("");
  const clear = () => setQuery("");
  return { query, clear, search: { placeholder, onChangeText: setQuery, onCancel: clear } };
}

/** Shows the jump results in place of `children` while the query has input. */
export function JumpSearchLayout({
  jump,
  inboxes,
  spaces,
  scrollProps,
  onOpenSpace,
  onOpenTerminal,
  onOpenComputer,
  children,
}: {
  readonly jump: JumpSearch;
  readonly inboxes: readonly ComputerInbox[];
  readonly spaces?: readonly IndexedSpace[] | undefined;
  /** Page scroll props for the results list (system insets, Android bar elevation). */
  readonly scrollProps?: ScrollViewProps | undefined;
  readonly onOpenSpace?: ((target: OpenedSpaceTarget) => void) | undefined;
  readonly onOpenTerminal: (
    reference: TerminalReference,
    title: string,
    place?: TerminalPlace,
  ) => void;
  readonly onOpenComputer: (computer: { id: string; name: string }) => void;
  readonly children: ReactNode;
}) {
  const searching = jump.query.trim() !== "";
  return (
    <>
      {/* Results come first so they are the bar's tracked ScrollView while searching. */}
      {searching && (
        <SidebarSearchResults
          explainerQuery={jump.query}
          onExplainerChoose={jump.clear}
          result={searchSidebar(inboxes, jump.query, spaces)}
          scrollProps={scrollProps}
          onOpenSpace={
            onOpenSpace
              ? (target) => {
                  jump.clear();
                  onOpenSpace(target);
                }
              : undefined
          }
          onOpenTerminal={(reference, title, place) => {
            jump.clear();
            onOpenTerminal(reference, title, place);
          }}
          onOpenComputer={(computer) => {
            jump.clear();
            onOpenComputer(computer);
          }}
        />
      )}
      <View style={searching ? styles.hidden : styles.fill}>{children}</View>
    </>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 }, hidden: { display: "none" } });
