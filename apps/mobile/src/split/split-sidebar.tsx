import type { TerminalReference } from "@sigo/terminals/contract";
import { useState, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import type { ComputerInbox } from "../inbox/account-inbox-feed.ts";
import { usePageHeader, type PageHeaderPatch } from "../page-header/page-header-slot.tsx";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import type { TerminalPlace } from "../terminal-link.ts";
import { Icon } from "../ui/index.ts";
import { SidebarSearchResults } from "./sidebar-search-results.tsx";
import { searchSidebar } from "./sidebar-search.ts";

// iPad sidebar column (IPadSplit) under the pinned native bar the shell declares over it (SIGO-663, decision 0125 §6):
// the jump search is the bar's system search field, the Inbox list (with the Bots section scrolling inside it) is the
// column's first scroll view so the large title collapses with it, and Spaces stays docked at the bottom with its own
// section header, which carries the `My computers` back while a computer is open.

export function SplitSidebar({
  inboxes,
  inbox,
  spaces,
  spacesOpen,
  onSpacesOpen,
  spacesBack,
  onOpenTerminal,
  onOpenComputer,
}: {
  readonly inboxes: readonly ComputerInbox[];
  /** Sidebar Inbox; its ScrollView must come first in the column. */
  readonly inbox: ReactNode;
  readonly spaces: ReactNode;
  readonly spacesOpen: boolean;
  readonly onSpacesOpen: (open: boolean) => void;
  /** Back from an opened computer or device confirmation in the docked Spaces section. */
  readonly spacesBack?: { readonly title: string; readonly onPress: () => void } | undefined;
  readonly onOpenTerminal: (
    reference: TerminalReference,
    title: string,
    place?: TerminalPlace,
  ) => void;
  readonly onOpenComputer: (computer: { id: string; name: string }) => void;
}) {
  const colors = useThemeColors();
  const [query, setQuery] = useState("");
  const [search] = useState<PageHeaderPatch>(() => ({
    search: {
      placeholder: "Jump to terminal or Space",
      onChangeText: setQuery,
      onCancel: () => setQuery(""),
    },
  }));
  usePageHeader(search);
  const searching = query.trim() !== "";
  return (
    <>
      {/* Results come first so they are the bar's tracked ScrollView while searching. */}
      {searching && (
        <SidebarSearchResults
          result={searchSidebar(inboxes, query)}
          onOpenTerminal={(reference, title, place) => {
            setQuery("");
            onOpenTerminal(reference, title, place);
          }}
          onOpenComputer={(computer) => {
            setQuery("");
            onSpacesOpen(true);
            onOpenComputer(computer);
          }}
        />
      )}
      {/* The column stays mounted while searching so Inbox filters and opened computers keep their state. */}
      <View style={searching ? styles.hidden : styles.fill}>
        <View style={styles.fill}>{inbox}</View>
        <View testID="sidebar-spaces" style={styles.docked}>
          <View style={[styles.spacesHeader, { borderTopColor: colors.line }]}>
            {spacesBack !== undefined && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={spacesBack.title}
                testID="sidebar-spaces-back"
                hitSlop={8}
                onPress={spacesBack.onPress}
                style={styles.back}
              >
                <Icon accessible={false} name="chevron-back" size={16} color={colors.accent} />
                <Text className="text-body text-accent">{spacesBack.title}</Text>
              </Pressable>
            )}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Spaces"
              accessibilityState={{ expanded: spacesOpen }}
              testID="sidebar-spaces-toggle"
              onPress={() => onSpacesOpen(!spacesOpen)}
              style={styles.toggle}
            >
              <Text className="flex-1 text-title-lg font-semibold text-fg">Spaces</Text>
              <Icon
                accessible={false}
                name={spacesOpen ? "chevron-down" : "chevron-up"}
                size={14}
                color={colors.fgMuted}
              />
            </Pressable>
          </View>
          {/* Spaces in the iPad sidebar scrolls independently. */}
          <View
            className="bg-surface-grouped"
            style={spacesOpen ? styles.spacesContent : styles.hidden}
          >
            {spaces}
          </View>
        </View>
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  hidden: { display: "none" },
  spacesHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 20,
    paddingTop: 12,
    paddingBottom: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  back: { flexDirection: "row", alignItems: "center", gap: 2 },
  toggle: { flex: 1, flexDirection: "row", alignItems: "center", gap: 8 },
  /** Spaces is docked at the bottom up to 45% of sidebar height (design decision); content scrolls inside. */
  docked: { maxHeight: "45%", flexShrink: 1 },
  spacesContent: { flexShrink: 1 },
});
