import type { ComputerSpace, LayoutView } from "@sigo/layout/client";
import type { TerminalDirectory } from "@sigo/terminals/contract";
import { useEffect } from "react";
import { BackHandler, Pressable, Text, View } from "react-native";

import type {
  ComputerConnectionBanner,
  SpaceMachineIssue,
} from "../environment/connection-scope.ts";
import type { ComputerInbox } from "../inbox/account-inbox-feed.ts";
import { useNow } from "../inbox/use-now.ts";
import type { PageHeader } from "../page-header/page-header.ts";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { Callout, Card, EmptyState, Icon, SkeletonList } from "../ui/index.ts";
import { AgentRow } from "./agent-row.tsx";
import type { OpenTerminal } from "./computer-tree-rows.tsx";
import { spaceDetailStyles as styles } from "./space-detail-styles.ts";
import { spaceRows, type SpaceRow } from "./space-rows.ts";
import { SpacesScrollView } from "./spaces-scroll.tsx";

// The page of a Space (board IOSSpaceDetail, decision 0202): a native bar with the name and its place, and every pane as
// a row in the order of the tabs, so any of them is found by its name and its last line.

const EMPTY_INBOXES: readonly ComputerInbox[] = [];

function SpaceHeaderTitle({
  title,
  subtitle,
}: {
  readonly title: string;
  readonly subtitle?: string | undefined;
}) {
  return (
    <View style={styles.barTitles}>
      <Text
        accessibilityRole="header"
        numberOfLines={1}
        className="text-title font-semibold text-fg"
      >
        {title}
      </Text>
      {subtitle !== undefined && subtitle.length > 0 && (
        <Text numberOfLines={1} className="text-caption text-fg-subtle">
          {subtitle}
        </Text>
      )}
    </View>
  );
}

/** Native navigation bar description for pushed IOSSpaceDetail screens (decision 0126 & 0061). */
export function spaceDetailPageHeader({
  title,
  subtitle,
  right,
  scrolled = false,
}: {
  readonly title: string;
  readonly subtitle?: string | undefined;
  readonly right?: PageHeader["right"];
  readonly scrolled?: boolean;
}): PageHeader {
  return {
    title,
    titleMode: "standard",
    backTitle: "Spaces",
    contentBehindBar: false,
    titleView: (
      <View style={styles.barTitleBox}>
        <SpaceHeaderTitle title={title} subtitle={subtitle} />
      </View>
    ),
    ...(right !== undefined && right.length > 0 && { right }),
    scrolled,
  };
}

export function SpaceDetail({
  space,
  computerName,
  directory,
  layout,
  inboxes = EMPTY_INBOXES,
  loading,
  failed,
  banner,
  retryConnection,
  offlineSnapshot = false,
  machineIssue,
  active,
  creatingTerminal = false,
  createError,
  onAddTerminal,
  showInlineHeader = false,
  onRetry,
  onBack,
  onOpenTerminal,
}: {
  readonly space: ComputerSpace;
  readonly computerName?: string | undefined;
  readonly directory: TerminalDirectory;
  readonly layout: LayoutView | undefined;
  readonly inboxes?: readonly ComputerInbox[] | undefined;
  readonly loading: boolean;
  readonly failed: boolean;
  readonly banner?: ComputerConnectionBanner | undefined;
  readonly offlineSnapshot?: boolean;
  readonly retryConnection?: (() => void) | undefined;
  readonly machineIssue?: SpaceMachineIssue | undefined;
  /** True when visible and foregrounded; controls Android hardware back when embedded. */
  readonly active: boolean;
  readonly creatingTerminal?: boolean;
  readonly createError?: string | undefined;
  /** Starts a terminal in a tab of its own; undefined while the computer is out of reach. */
  readonly onAddTerminal?: (() => void) | undefined;
  /** Show inline back + header when embedded outside a native detail stack. */
  readonly showInlineHeader?: boolean;
  readonly onRetry: () => void;
  readonly onBack?: (() => void) | undefined;
  readonly onOpenTerminal: OpenTerminal;
}) {
  const colors = useThemeColors();
  const now = useNow();
  const rows = spaceRows({
    directory,
    layout,
    coreId: space.coreId,
    spaceId: space.spaceId,
    entries: inboxes.flatMap(({ inbox }) => inbox?.entries ?? []),
    off: offlineSnapshot,
    now,
  });

  // Only intercept Android hardware back when embedded inside a tab (pushed screens use stack back).
  useEffect(() => {
    if (!active || !showInlineHeader || !onBack) return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      onBack();
      return true;
    });
    return () => subscription.remove();
  }, [active, showInlineHeader, onBack]);

  const branch = space.repository?.branch;
  const hostName = computerName ?? directory.name;
  const subtitle = [space.machine?.name, branch, hostName].filter(Boolean).join(" · ");

  return (
    <SpacesScrollView
      className="bg-surface-grouped"
      contentContainerClassName="pb-8"
      testID="space-detail"
    >
      {showInlineHeader && (
        <View style={styles.inlineHeader}>
          {onBack && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Back to Spaces"
              onPress={onBack}
              style={styles.inlineBack}
            >
              <Icon name="chevron-back" size={18} color={colors.accent} />
              <Text className="text-body text-accent">Spaces</Text>
            </Pressable>
          )}
          <View style={styles.inlineTitleGroup}>
            <Text accessibilityRole="header" className="text-title font-semibold text-fg">
              {space.name}
            </Text>
            {subtitle.length > 0 && (
              <Text className="text-caption text-fg-subtle" numberOfLines={1}>
                {subtitle}
              </Text>
            )}
          </View>
        </View>
      )}

      {(offlineSnapshot || banner || machineIssue || failed) && (
        <View style={styles.notices}>
          {offlineSnapshot && (
            <Callout tone="neutral" testID="space-detail-offline-snapshot">
              Showing last known state. This snapshot is not live.
            </Callout>
          )}
          {banner && (
            <Callout
              tone={banner.tone}
              alert={retryConnection !== undefined || banner.tone === "neutral"}
              icon={banner.detail !== ""}
              {...(retryConnection && { action: { label: "Retry", onPress: retryConnection } })}
              testID={`space-banner-${banner.scope}`}
            >
              {banner.detail ? `${banner.title}. ${banner.detail}` : banner.title}
            </Callout>
          )}
          {machineIssue && (
            <Callout
              tone={machineIssue.state === "identity_mismatch" ? "destructive" : "warning"}
              alert
              testID="space-machine-issue"
            >
              {`${machineIssue.title}. ${machineIssue.detail}`}
            </Callout>
          )}
          {failed &&
            !machineIssue &&
            banner?.scope !== "transport" &&
            banner?.scope !== "local_core" && (
              <Callout
                tone="neutral"
                action={{ label: "Retry", onPress: onRetry }}
                testID="space-retry"
              >
                Could not load layout, reconnecting. The latest layout will appear once restored.
              </Callout>
            )}
        </View>
      )}

      {loading && !layout && (
        <View style={styles.padded}>
          <SkeletonList
            count={2}
            accessibilityLabel="Loading Space"
            itemClassName="h-[52px] w-full rounded-card"
            className="gap-2.5"
          />
        </View>
      )}

      {createError && (
        <View style={styles.notices}>
          <Callout tone="destructive" alert testID="space-add-terminal-error">
            {createError}
          </Callout>
        </View>
      )}
      {rows.length > 0 ? (
        <SpaceRowList rows={rows} off={offlineSnapshot} onOpenTerminal={onOpenTerminal} />
      ) : (
        !loading && (
          <View style={styles.padded}>
            <EmptyState
              icon="terminal-outline"
              title="Nothing runs here"
              text={`Terminals and agents that you start in ${space.name} show up here.`}
              {...(onAddTerminal && {
                action: {
                  label: creatingTerminal ? "Starting…" : "New terminal",
                  onPress: onAddTerminal,
                  testID: "space-add-terminal",
                },
              })}
            />
          </View>
        )
      )}
    </SpacesScrollView>
  );
}

/** The panes of a Space, or what no Space shows, as one card. */
export function SpaceRowList({
  rows,
  off,
  onOpenTerminal,
}: {
  readonly rows: readonly SpaceRow[];
  readonly off: boolean;
  readonly onOpenTerminal: OpenTerminal;
}) {
  return (
    <View style={styles.list}>
      <Card pad="none" radius="list" className="overflow-hidden">
        {rows.map((row, index) => {
          const { target } = row;
          return (
            <AgentRow
              key={row.key}
              agent={row}
              lead={16}
              off={off}
              line={index < rows.length - 1}
              joined={row.joined}
              testID={
                target
                  ? `space-pane-${target.reference.terminalId}`
                  : `space-placeholder-${row.key}`
              }
              onPress={target && (() => onOpenTerminal(target.reference, row.name, target.place))}
            />
          );
        })}
      </Card>
    </View>
  );
}
