import type { LayoutView } from "@sigo/layout/client";
import type { InboxEntry, TerminalDirectory } from "@sigo/terminals/contract";
import type { ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";

import type { ComputerConnectionBanner } from "../environment/connection-scope.ts";
import type { ComputerInbox } from "../inbox/account-inbox-feed.ts";
import { useNow } from "../inbox/use-now.ts";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { Button, Callout, Card, Icon, SkeletonList } from "../ui/index.ts";
import {
  openedSpace,
  OutsideTreeRow,
  spaceLabel,
  SpaceTreeRow,
  type OpenSpace,
  type OpenTerminal,
} from "./computer-tree-rows.tsx";
import { computerTree, type TreeGroup } from "./computer-tree.ts";
import { SpaceListRow } from "./space-list-row.tsx";
import { OUTSIDE_NAME } from "./space-target.ts";
import { SpacesScrollView } from "./spaces-scroll.tsx";

// What one computer holds on the Spaces page (board IOSSpaces): one card with its Spaces, one more for each Remote
// machine it reaches, and what no Space shows at the end. On the phone a Space is a row that leads to its page; in the
// iPad sidebar it opens in place (decision 0202).

export interface ComputerTreeSectionProps {
  readonly directory: TerminalDirectory;
  /** Layouts aligned with directory.cores order. */
  readonly layouts: (LayoutView | undefined)[];
  readonly loading: boolean;
  readonly failed: boolean;
  /** Core IDs whose layout fetch failed: machine targets update their own status row without triggering the global failure banner. */
  readonly failedCoreIds: ReadonlySet<string>;
  /** Environment-level four-scope connection and directory freshness banner. */
  readonly banner?: ComputerConnectionBanner | undefined;
  readonly retryConnection?: (() => void) | undefined;
  /** Brief notice shown when an open Space was closed on another device. */
  readonly notice?: string | undefined;
  readonly onRetry: () => void;
  readonly approvals?: ReactNode;
  /** The agents of this computer, from its Inbox. */
  readonly entries?: readonly InboxEntry[] | undefined;
  /** The computer cannot be reached: its rows are what the phone saw last. */
  readonly off?: boolean;
  /** In the iPad sidebar a Space opens in place; the first one with agents starts open on the first computer. */
  readonly tree?: { readonly startOpen: boolean } | undefined;
  readonly onOpenSpace: OpenSpace;
  /** Goes to what no Space shows. The tree opens that in place. */
  readonly onOpenOutside?: (() => void) | undefined;
  readonly onNewSpace?: (() => void) | undefined;
  readonly onOpenTerminal: OpenTerminal;
}

const NO_ENTRIES: readonly InboxEntry[] = [];

/** The body of one computer's section, under its heading. */
export function ComputerTreeSection({
  directory,
  layouts,
  loading,
  failed,
  failedCoreIds,
  banner,
  retryConnection,
  notice,
  onRetry,
  approvals,
  entries = NO_ENTRIES,
  off = false,
  tree: inPlace,
  onOpenSpace,
  onOpenOutside,
  onNewSpace,
  onOpenTerminal,
}: ComputerTreeSectionProps) {
  const now = useNow();
  const tree = computerTree({ directory, layouts, failedCoreIds, entries, off, now });
  const spaces = tree.groups.flatMap((group) => group.spaces);
  const anything = spaces.length + tree.outside.length > 0;
  const firstOpen = inPlace?.startOpen
    ? spaces.find(({ agents }) => agents.length > 0)?.key
    : undefined;
  // What no Space shows is the last row of the computer's own card.
  const ownCard = tree.groups.some(({ machine }) => !machine);
  const outside =
    tree.outside.length > 0 && !inPlace ? (
      <SpaceListRow
        name={OUTSIDE_NAME}
        icon="terminal-outline"
        agents={tree.outside}
        off={off}
        last
        testID={`outside-spaces-${directory.environmentId}`}
        onPress={() => onOpenOutside?.()}
      />
    ) : (
      tree.outside.length > 0 && (
        <OutsideTreeRow
          environmentId={directory.environmentId}
          agents={tree.outside}
          // With no Space above it, it is all there is to see.
          initiallyOpen={spaces.length === 0}
          off={off}
          onOpenTerminal={onOpenTerminal}
        />
      )
    );

  return (
    <View style={styles.section}>
      {approvals}
      {notice && (
        <Callout tone="neutral" testID="space-closed-notice">
          {notice}
        </Callout>
      )}
      {/* While it only reconnects, the heading of the computer says so. */}
      {banner
        ? (banner.detail !== "" || retryConnection) && (
            <ConnectionNote testID={`computer-banner-${banner.scope}`} onRetry={retryConnection}>
              {banner.detail ? `${banner.title}. ${banner.detail}` : banner.title}
            </ConnectionNote>
          )
        : failed && (
            <ConnectionNote testID="layout-retry" onRetry={onRetry}>
              The Spaces could not be read. This is what was here last.
            </ConnectionNote>
          )}
      {loading && !anything && (
        <SkeletonList
          count={2}
          accessibilityLabel="Loading Spaces"
          itemClassName="h-[52px] w-full rounded-grouped"
          className="gap-2.5"
        />
      )}
      {!ownCard && outside && (
        <Card pad="none" radius="list" className="overflow-hidden">
          {outside}
        </Card>
      )}
      {tree.groups.map((group) => (
        <View key={group.key} testID={group.machine && `space-machine-${group.machine.name}`}>
          {group.machine && <MachineHeading machine={group.machine} />}
          {group.spaces.length > 0 && (
            <Card pad="none" radius="list" className="overflow-hidden">
              {group.spaces.map((item, index) => {
                const last =
                  index === group.spaces.length - 1 && (group.machine !== undefined || !outside);
                return inPlace ? (
                  <SpaceTreeRow
                    key={item.key}
                    item={item}
                    initiallyOpen={item.key === firstOpen}
                    off={off}
                    last={last}
                    onOpenSpace={onOpenSpace}
                    onOpenTerminal={onOpenTerminal}
                  />
                ) : (
                  <SpaceListRow
                    key={item.key}
                    name={spaceLabel(item.space)}
                    icon={item.worktree ? "git-branch-outline" : "folder-open-outline"}
                    agents={item.agents}
                    worktree={item.worktree}
                    behind={item.space.repository?.behind}
                    off={off}
                    last={last}
                    testID={`space-row-${item.space.coreId}-${item.space.spaceId}`}
                    onPress={() => onOpenSpace(openedSpace(item.space))}
                  />
                );
              })}
              {!group.machine && outside}
            </Card>
          )}
        </View>
      ))}
      {!loading && !failed && !anything && tree.groups.length === 0 && (
        <Card pad="none" radius="list">
          <View className="gap-1 p-[18px]" testID="computer-empty">
            <Text className="text-title font-semibold text-fg">Nothing runs here yet</Text>
            <Text className="text-body text-fg-muted">
              Spaces and agents that you start on this computer show up here.
            </Text>
            {onNewSpace && !off && (
              <View className="pt-3">
                <Button variant="secondary" full onPress={onNewSpace} testID="computer-new-space">
                  New Space
                </Button>
              </View>
            )}
          </View>
        </Card>
      )}
    </View>
  );
}

/** One quiet sentence about the connection; the list under it stays as it was. */
function ConnectionNote({
  children,
  onRetry,
  testID,
}: {
  readonly children: string;
  readonly onRetry?: (() => void) | undefined;
  readonly testID: string;
}) {
  return (
    <View className="flex-row items-center gap-3 px-1" testID={testID}>
      <Text accessibilityLiveRegion="polite" className="min-w-0 flex-1 text-label text-fg-muted">
        {children}
      </Text>
      {onRetry && (
        <Button size="small" variant="secondary" onPress={onRetry} testID={`${testID}-retry`}>
          Try again
        </Button>
      )}
    </View>
  );
}

/** A Remote machine is named above its Spaces, one step smaller than the computer that reaches it. */
function MachineHeading({ machine }: { readonly machine: NonNullable<TreeGroup["machine"]> }) {
  const colors = useThemeColors();
  return (
    <View className="flex-row items-center gap-2 px-1 pb-2 pt-1">
      <Icon accessible={false} name="server-outline" size={16} color={colors.fgMuted} />
      <Text className="min-w-0 flex-1 text-label font-semibold text-fg-muted" numberOfLines={1}>
        {machine.name}
      </Text>
      {machine.note !== "" && <Text className="text-label text-fg-muted">{machine.note}</Text>}
    </View>
  );
}

/** One computer on a page of its own (kept for direct tests and focused computer flows). */
export function SpaceList({
  inboxes,
  ...props
}: Omit<ComputerTreeSectionProps, "entries" | "off"> & {
  readonly inboxes?: readonly ComputerInbox[] | undefined;
}) {
  return (
    <SpacesScrollView
      className="bg-surface-grouped"
      contentContainerClassName="p-4"
      testID="space-list"
    >
      <ComputerTreeSection
        {...props}
        entries={inboxes?.flatMap(({ inbox }) => inbox?.entries ?? [])}
        tree={{ startOpen: true }}
      />
    </SpacesScrollView>
  );
}

const styles = StyleSheet.create({ section: { gap: 10 } });
