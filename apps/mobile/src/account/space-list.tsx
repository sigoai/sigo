import type { ComputerSpace, LayoutView } from "@sigo/layout/client";
import { computerSpaces, machineStatusText } from "@sigo/layout/client";
import type { TerminalDirectory, TerminalReference } from "@sigo/terminals/contract";
import type { ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import type { ComputerConnectionBanner } from "../environment/connection-scope.ts";
import type { ComputerInbox } from "../inbox/account-inbox-feed.ts";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import type { TerminalPlace } from "../terminal-link.ts";
import {
  Callout,
  Card,
  EmptyState,
  Icon,
  SettingsGroup,
  SettingsRow,
  SkeletonList,
} from "../ui/index.ts";
import { buildPaneStatusLookup, type PaneStatusLookup } from "./pane-geometry.ts";
import { TabMiniMap } from "./pane-map.tsx";
import {
  emptyMachineCores,
  layoutSpace,
  spaceCards,
  terminalLabel,
  terminalPlaceOf,
  unplacedTerminals,
} from "./space-views.ts";
import { SpacesScrollView } from "./spaces-scroll.tsx";
import { TerminalTile } from "./terminal-tile.tsx";

// Mobile Spaces list (IOSSpaces): renders real Spaces grouped by repository checkout with linked worktrees nested
// inside the same 22pt card, live status-colored split mini-maps, and remote `hc machine` / unplaced terminal sections.

export interface OpenedSpaceTarget {
  readonly environmentId: string;
  readonly computerName: string;
  readonly coreId: string;
  readonly spaceId: string;
  readonly spaceName: string;
  readonly branch?: string | undefined;
}

export interface SpaceListContentProps {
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
  /** Optional status lookup from live Inbox streams; defaults to neutral Idle cells when omitted. */
  readonly statusLookup?: PaneStatusLookup | undefined;
  /** Show the computer name heading above cards (used in standalone single-computer mode; omitted when parent renders the IOSSpaces computer section header). */
  readonly showComputerHeading?: boolean;
  /** Show the empty state when this computer has no Spaces, unplaced terminals, or empty machines. */
  readonly showEmptyState?: boolean;
  readonly onOpenSpace: (space: {
    coreId: string;
    spaceId: string;
    spaceName: string;
    branch?: string | undefined;
  }) => void;
  readonly onOpenTerminal: (
    reference: TerminalReference,
    title: string,
    place?: TerminalPlace,
  ) => void;
}

const EMPTY_LOOKUP: PaneStatusLookup = buildPaneStatusLookup([]);

/** Inner section content for one computer's Spaces, shared between the multi-computer IOSSpaces list and standalone SpaceList. */
export function SpaceListSectionContent({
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
  statusLookup = EMPTY_LOOKUP,
  showComputerHeading = false,
  showEmptyState = true,
  onOpenSpace,
  onOpenTerminal,
}: SpaceListContentProps) {
  const coreIds = directory.cores.map(({ coreId }) => coreId);
  const layoutByCore = new Map(coreIds.map((coreId, index) => [coreId, layouts[index]]));
  const spaces = computerSpaces(directory.cores, layouts);
  const cards = spaceCards(spaces);
  const unplaced = unplacedTerminals(directory, layouts);
  const emptyMachines = emptyMachineCores(directory, layouts, spaces, failedCoreIds);

  return (
    <View style={styles.sectionBody}>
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
      {loading && cards.length === 0 && (
        <SkeletonList
          count={2}
          accessibilityLabel="Loading Spaces"
          itemClassName="h-[52px] w-full rounded-card"
          className="gap-2.5"
        />
      )}
      {directory.cores.map(({ coreId, machine }) => {
        if (!machine) return null;
        const layoutFailed = failedCoreIds.has(coreId);
        if (machine.state === "connected" && !layoutFailed) return null;
        return (
          <View
            key={coreId}
            className="flex-row items-center gap-2 px-1"
            testID={`space-machine-${machine.name}`}
          >
            <View className="h-[7px] w-[7px] rounded-full bg-fg-subtle" />
            <Text className="text-label text-fg-subtle" numberOfLines={2}>
              {machine.name} ·{" "}
              {machine.state === "connected"
                ? "Could not load layout, reconnecting"
                : machine.state === "identity_mismatch"
                  ? "Identity changed · Isolated without affecting this computer or other remote machines"
                  : machineStatusText(machine)}
            </Text>
          </View>
        );
      })}
      {emptyMachines.map((core) => (
        <View
          key={core.coreId}
          className="flex-row items-center gap-2 px-1"
          testID={`space-machine-empty-${core.machine?.name ?? core.coreId}`}
        >
          <View className="h-[7px] w-[7px] rounded-full bg-status-done" />
          <Text className="text-label text-fg-subtle" numberOfLines={1}>
            {core.machine?.name} · Online · No Spaces yet
          </Text>
        </View>
      ))}
      {cards.length > 0 && (
        <View style={styles.cardStack}>
          {showComputerHeading && directory.name && (
            <Text className="px-1 text-label font-semibold uppercase tracking-wide text-fg-subtle">
              {directory.name}
            </Text>
          )}
          {cards.map(({ space, worktrees }) => (
            <SpaceCard
              key={`${space.coreId}/${space.spaceId}`}
              environmentId={directory.environmentId}
              space={space}
              worktrees={worktrees}
              layoutByCore={layoutByCore}
              statusLookup={statusLookup}
              onOpenSpace={onOpenSpace}
            />
          ))}
        </View>
      )}
      {unplaced.length > 0 && (
        <SettingsGroup caption="Terminals not in a Space">
          {unplaced.map(({ coreId, coreName, terminal }) => {
            const label = terminalLabel(terminal);
            return (
              <SettingsRow
                key={`${coreId}/${terminal.address}`}
                label={label}
                sub={`${coreName} · ${terminal.address} · Running`}
                leading={<TerminalTile label={label} size="sm" />}
                chevron
                accessibilityRole="button"
                testID={`unplaced-terminal-${coreId}-${terminal.address}`}
                onPress={() =>
                  onOpenTerminal(
                    {
                      environmentId: directory.environmentId,
                      coreId,
                      address: terminal.address,
                    },
                    label,
                    terminalPlaceOf(terminal, directory.name),
                  )
                }
              />
            );
          })}
        </SettingsGroup>
      )}
      {showEmptyState &&
        !loading &&
        !failed &&
        cards.length === 0 &&
        unplaced.length === 0 &&
        emptyMachines.length === 0 && (
          <EmptyState
            icon="browsers-outline"
            title="No Spaces yet"
            text="Spaces opened on your computer will appear here."
          />
        )}
    </View>
  );
}

/** Standalone single-computer scrollable Space list (kept for direct tests and focused computer flows). */
export function SpaceList(
  props: Omit<SpaceListContentProps, "showComputerHeading" | "showEmptyState" | "statusLookup"> & {
    readonly inboxes?: readonly ComputerInbox[] | undefined;
  },
) {
  const statusLookup = props.inboxes ? buildPaneStatusLookup(props.inboxes) : EMPTY_LOOKUP;
  return (
    <SpacesScrollView
      className="bg-surface-grouped"
      contentContainerClassName="p-4 gap-6"
      testID="space-list"
    >
      <SpaceListSectionContent
        {...props}
        statusLookup={statusLookup}
        showComputerHeading
        showEmptyState
      />
    </SpacesScrollView>
  );
}

function SpaceCard({
  environmentId,
  space,
  worktrees,
  layoutByCore,
  statusLookup,
  onOpenSpace,
}: {
  readonly environmentId: string;
  readonly space: ComputerSpace;
  readonly worktrees: readonly ComputerSpace[];
  readonly layoutByCore: ReadonlyMap<string, LayoutView | undefined>;
  readonly statusLookup: PaneStatusLookup;
  readonly onOpenSpace: (space: {
    coreId: string;
    spaceId: string;
    spaceName: string;
    branch?: string | undefined;
  }) => void;
}) {
  return (
    <Card pad="none" radius="grouped" className="overflow-hidden">
      <SpaceRow
        environmentId={environmentId}
        space={space}
        layout={layoutByCore.get(space.coreId)}
        statusLookup={statusLookup}
        onPress={() =>
          onOpenSpace({
            coreId: space.coreId,
            spaceId: space.spaceId,
            spaceName: space.name,
            branch: space.repository?.branch,
          })
        }
      />
      {worktrees.map((worktree) => (
        <SpaceRow
          key={`${worktree.coreId}/${worktree.spaceId}`}
          environmentId={environmentId}
          space={worktree}
          layout={layoutByCore.get(worktree.coreId)}
          statusLookup={statusLookup}
          nested
          onPress={() =>
            onOpenSpace({
              coreId: worktree.coreId,
              spaceId: worktree.spaceId,
              spaceName: worktree.name,
              branch: worktree.repository?.branch,
            })
          }
        />
      ))}
    </Card>
  );
}

function SpaceRow({
  environmentId,
  space,
  layout,
  statusLookup,
  nested = false,
  onPress,
}: {
  readonly environmentId: string;
  readonly space: ComputerSpace;
  readonly layout: LayoutView | undefined;
  readonly statusLookup: PaneStatusLookup;
  readonly nested?: boolean;
  readonly onPress: () => void;
}) {
  const colors = useThemeColors();
  const rawSpace = layoutSpace(layout, space.spaceId);
  const branch = space.repository?.branch;
  const subtitleParts = [space.machine?.name, space.core, branch].filter(Boolean);
  const subtitle = subtitleParts.join(" · ");
  const behind = space.repository?.behind;

  if (nested) {
    return (
      <Pressable
        onPress={onPress}
        testID={`space-row-${space.coreId}-${space.spaceId}`}
        accessibilityRole="button"
        accessibilityLabel={`${space.name}${branch ? `, ${branch}` : ""}, linked worktree`}
        style={({ pressed }) => [
          styles.nestedRow,
          { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.lineHair },
          pressed && styles.pressed,
        ]}
      >
        <Icon accessible={false} name="git-branch-outline" size={14} color={colors.fgSubtle} />
        <View style={styles.nestedText}>
          <Text className="text-body text-fg" numberOfLines={1}>
            {space.name}
          </Text>
          {subtitle.length > 0 && (
            <Text className="text-caption text-fg-subtle" numberOfLines={1}>
              {subtitle}
            </Text>
          )}
        </View>
        <TabMiniMap
          space={rawSpace}
          environmentId={environmentId}
          coreId={space.coreId}
          lookup={statusLookup}
        />
      </Pressable>
    );
  }

  return (
    <Pressable
      onPress={onPress}
      testID={`space-row-${space.coreId}-${space.spaceId}`}
      accessibilityRole="button"
      accessibilityLabel={`${space.name}${branch ? `, ${branch}` : ""}`}
      style={({ pressed }) => [styles.primaryRow, pressed && styles.pressed]}
    >
      <TerminalTile label={space.name} size="sm" />
      <View style={styles.primaryText}>
        <Text className="text-title font-semibold text-fg" numberOfLines={1}>
          {space.name}
        </Text>
        {subtitle.length > 0 && (
          <Text className="min-w-0 shrink text-label text-fg-subtle" numberOfLines={1}>
            {subtitle}
          </Text>
        )}
      </View>
      {behind !== undefined && behind > 0 && (
        <Text className="font-mono text-label text-status-attention">↓{behind}</Text>
      )}
      <TabMiniMap
        space={rawSpace}
        environmentId={environmentId}
        coreId={space.coreId}
        lookup={statusLookup}
      />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  sectionBody: { gap: 10 },
  cardStack: { gap: 10 },
  primaryRow: {
    minHeight: 52,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
  },
  primaryText: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "baseline",
    gap: 8,
  },
  nestedRow: {
    minHeight: 50,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingLeft: 24,
    paddingRight: 16,
  },
  nestedText: {
    flex: 1,
    minWidth: 0,
    paddingVertical: 7,
  },
  pressed: { opacity: 0.65 },
});
