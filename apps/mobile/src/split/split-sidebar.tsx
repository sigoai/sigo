import type { TerminalReference } from "@sigo/terminals/contract";
import type { ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import type { OpenedSpaceTarget } from "../account/computer-tree-section.tsx";
import type { IndexedSpace } from "../account/computers-home.tsx";
import type { ComputerInbox } from "../inbox/account-inbox-feed.ts";
import { usePageHeader } from "../page-header/page-header-slot.tsx";
import type { BackAction } from "../page-header/page-header.ts";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import type { TerminalPlace } from "../terminal-link.ts";
import { Icon } from "../ui/index.ts";
import { JumpSearchLayout, useJumpSearch } from "./jump-search.tsx";

// iPad sidebar column (IPadSplit) under the pinned native bar the shell declares over it (SIGO-663, decision 0126 §6):
// the jump search is the bar's system search field, the Inbox list (with the Bots section scrolling inside it) is the
// column's first scroll view so the large title collapses with it, and Spaces stays docked at the bottom with its own
// section header, which carries the `My computers` back while a computer is open.

export function SplitSidebar({
  inboxes,
  indexedSpaces,
  inbox,
  computersNode,
  computersOpen,
  onComputersOpen,
  computersBack,
  onOpenSpace,
  onOpenTerminal,
  onOpenComputer,
}: {
  readonly inboxes: readonly ComputerInbox[];
  readonly indexedSpaces?: readonly IndexedSpace[] | undefined;
  /** Sidebar Inbox; its ScrollView must come first in the column. */
  readonly inbox: ReactNode;
  readonly computersNode: ReactNode;
  readonly computersOpen: boolean;
  readonly onComputersOpen: (open: boolean) => void;
  /** Optional back action in the docked Spaces section (e.g. device confirmation). */
  readonly computersBack?: BackAction | undefined;
  readonly onOpenSpace?: ((target: OpenedSpaceTarget) => void) | undefined;
  readonly onOpenTerminal: (
    reference: TerminalReference,
    title: string,
    place?: TerminalPlace,
  ) => void;
  readonly onOpenComputer: (computer: { id: string; name: string }) => void;
}) {
  const colors = useThemeColors();
  const jump = useJumpSearch("Jump to terminal or Space");
  usePageHeader({ search: jump.search });
  return (
    <JumpSearchLayout
      jump={jump}
      inboxes={inboxes}
      spaces={indexedSpaces}
      onOpenSpace={onOpenSpace}
      onOpenTerminal={onOpenTerminal}
      onOpenComputer={(computer) => {
        onComputersOpen(true);
        onOpenComputer(computer);
      }}
    >
      <View style={styles.fill}>{inbox}</View>
      <View testID="sidebar-computers" style={styles.docked}>
        <View style={[styles.computersHeader, { borderTopColor: colors.line }]}>
          {computersBack !== undefined && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Back to ${computersBack.title}`}
              testID="sidebar-computers-back"
              hitSlop={8}
              onPress={computersBack.onPress}
              style={styles.back}
            >
              <Icon accessible={false} name="chevron-back" size={16} color={colors.accent} />
              <Text className="text-body text-accent">{computersBack.title}</Text>
            </Pressable>
          )}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Computers"
            accessibilityState={{ expanded: computersOpen }}
            testID="sidebar-computers-toggle"
            onPress={() => onComputersOpen(!computersOpen)}
            style={styles.toggle}
          >
            <Text className="flex-1 text-title-lg font-semibold text-fg">Computers</Text>
            <Icon
              accessible={false}
              name={computersOpen ? "chevron-down" : "chevron-up"}
              size={14}
              color={colors.fgMuted}
            />
          </Pressable>
        </View>
        {/* Computers in the iPad sidebar scrolls independently. */}
        <View
          className="bg-surface-grouped"
          style={computersOpen ? styles.computersContent : styles.hidden}
        >
          {computersNode}
        </View>
      </View>
    </JumpSearchLayout>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  hidden: { display: "none" },
  computersHeader: {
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
  computersContent: { flexShrink: 1 },
});
