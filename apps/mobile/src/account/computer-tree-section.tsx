import type { LayoutView } from "@sigo/layout/client";
import type { InboxEntry, TerminalDirectory } from "@sigo/terminals/contract";
import type { ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";

import type { ComputerConnectionBanner } from "../environment/connection-scope.ts";
import type { ComputerInbox } from "../inbox/account-inbox-feed.ts";
import { useNow } from "../inbox/use-now.ts";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { Callout, Card, Icon, SkeletonList } from "../ui/index.ts";
import {
  OutsideTreeRow,
  SpaceTreeRow,
  type OpenSpace,
  type OpenTerminal,
} from "./computer-tree-rows.tsx";
import { computerTree, type TreeGroup } from "./computer-tree.ts";
import { ComputersScrollView } from "./computers-scroll.tsx";

// What one computer holds on the Computers page (board IOSSpaces): one card with its Spaces, one more for each Remote
// machine it reaches, and what no Space shows at the end.

export interface OpenedSpaceTarget {
  readonly environmentId: string;
  readonly computerName: string;
  readonly coreId: string;
  readonly spaceId: string;
  readonly spaceName: string;
  readonly branch?: string | undefined;
}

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
  /** Computer directory refresh failed: keep the previous list while reconnecting. */
  readonly reconnecting?: boolean;
  /** Brief notice shown when an open Space was closed on another device. */
  readonly notice?: string | undefined;
  readonly onRetry: () => void;
  readonly approvals?: ReactNode;
  /** The agents of this computer, from its Inbox. */
  readonly entries?: readonly InboxEntry[] | undefined;
  /** The computer cannot be reached: its rows are what the phone saw last. */
  readonly off?: boolean;
  /** The first Space with agents starts open. Only the first computer of the page does that. */
  readonly startOpen?: boolean;
  readonly onOpenSpace: OpenSpace;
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
  reconnecting = false,
  notice,
  onRetry,
  approvals,
  entries = NO_ENTRIES,
  off = false,
  startOpen = false,
  onOpenSpace,
  onOpenTerminal,
}: ComputerTreeSectionProps) {
  const now = useNow();
  const tree = computerTree({ directory, layouts, failedCoreIds, entries, off, now });
  const spaces = tree.groups.flatMap((group) => group.spaces);
  const anything = spaces.length + tree.outside.length > 0;
  const firstOpen = startOpen ? spaces.find(({ agents }) => agents.length > 0)?.key : undefined;
  // What no Space shows is the last row of the computer's own card.
  const ownCard = tree.groups.some(({ machine }) => !machine);
  const outside = tree.outside.length > 0 && (
    <OutsideTreeRow
      environmentId={directory.environmentId}
      agents={tree.outside}
      // With no Space above it, it is all there is to see.
      initiallyOpen={spaces.length === 0}
      off={off}
      onOpenTerminal={onOpenTerminal}
    />
  );

  return (
    <View style={styles.section}>
      {approvals}
      {notice && (
        <Callout tone="neutral" testID="space-closed-notice">
          {notice}
        </Callout>
      )}
      {banner ? (
        <Callout
          tone={banner.tone}
          alert={retryConnection !== undefined || banner.tone === "neutral"}
          icon={banner.detail !== ""}
          {...(retryConnection && { action: { label: "Retry", onPress: retryConnection } })}
          testID={`computer-banner-${banner.scope}`}
        >
          {banner.detail ? `${banner.title}. ${banner.detail}` : banner.title}
        </Callout>
      ) : (
        reconnecting && (
          <Callout tone="neutral" testID="computer-reconnecting">
            Reconnecting. Showing the last loaded Spaces and terminals. They will sync automatically
            once restored.
          </Callout>
        )
      )}
      {failed && banner?.scope !== "transport" && banner?.scope !== "local_core" && (
        <Callout tone="neutral" action={{ label: "Retry", onPress: onRetry }} testID="layout-retry">
          Could not load layout, reconnecting. The latest layout will appear once restored.
        </Callout>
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
              {group.spaces.map((item, index) => (
                <SpaceTreeRow
                  key={item.key}
                  item={item}
                  initiallyOpen={item.key === firstOpen}
                  off={off}
                  last={
                    index === group.spaces.length - 1 && (group.machine !== undefined || !outside)
                  }
                  onOpenSpace={onOpenSpace}
                  onOpenTerminal={onOpenTerminal}
                />
              ))}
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
          </View>
        </Card>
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
}: Omit<ComputerTreeSectionProps, "entries" | "off" | "startOpen"> & {
  readonly inboxes?: readonly ComputerInbox[] | undefined;
}) {
  return (
    <ComputersScrollView
      className="bg-surface-grouped"
      contentContainerClassName="p-4"
      testID="space-list"
    >
      <ComputerTreeSection
        {...props}
        entries={inboxes?.flatMap(({ inbox }) => inbox?.entries ?? [])}
        startOpen
      />
    </ComputersScrollView>
  );
}

const styles = StyleSheet.create({ section: { gap: 10 } });
