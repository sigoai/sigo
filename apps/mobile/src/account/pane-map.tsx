import { isTerminalPane, type LayoutNode, type LayoutSpace } from "@sigo/layout/contract";
import type { TerminalDirectory, TerminalReference } from "@sigo/terminals/contract";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import type { TerminalPlace } from "../terminal-link.ts";
import { Icon, StatusDot, statusColor, type Status } from "../ui/index.ts";
import {
  describeLayoutPane,
  nodeWeight,
  type LivePaneDescriptor,
  type PaneStatusLookup,
} from "./pane-geometry.ts";

// Shared split-geometry renderers for IOSSpaces mini-maps and IOSSpaceDetail live pane thumbnails (decision 0061).

const MAX_MINI_TABS = 3;

/** Status indicator matching IOSSpaceDetail: solid/animated dot for attention/active/done, hollow ring for idle. */
export function PaneStatusDot({
  status,
  pingKey,
}: {
  readonly status: Status;
  readonly pingKey?: string | undefined;
}) {
  const colors = useThemeColors();
  if (status === "idle") {
    return (
      <View
        accessible={false}
        testID="status-dot-idle"
        style={[styles.idleDot, { borderColor: colors.fgSubtle }]}
      />
    );
  }
  return <StatusDot status={status} size="md" pingKey={pingKey} />;
}

function MiniNode({
  node,
  environmentId,
  coreId,
  lookup,
}: {
  readonly node: LayoutNode;
  readonly environmentId: string;
  readonly coreId: string;
  readonly lookup: PaneStatusLookup;
}) {
  const colors = useThemeColors();
  if (node.type === "row" || node.type === "column") {
    const children = node.children ?? [];
    if (children.length === 0) {
      return <View style={[styles.miniCell, { backgroundColor: colors.fillKeyActive }]} />;
    }
    return (
      <View
        style={[
          styles.splitContainer,
          node.type === "row" ? styles.rowDir : styles.colDir,
          styles.miniGap,
          { flex: nodeWeight(node) },
        ]}
      >
        {children.map((child) => (
          <MiniNode
            key={child.id}
            node={child}
            environmentId={environmentId}
            coreId={coreId}
            lookup={lookup}
          />
        ))}
      </View>
    );
  }
  const status: Status =
    isTerminalPane(node) && node.content?.terminal
      ? lookup.statusOf(environmentId, coreId, node.content.terminal)
      : "idle";
  const backgroundColor = status === "idle" ? colors.fillKeyActive : colors[statusColor(status)];
  return <View style={[styles.miniCell, { flex: nodeWeight(node), backgroundColor }]} />;
}

/**
 * IOSSpaces inline tab mini-map: draws up to 3 tabs at 30x22 pt in their real split geometry,
 * coloring each pane cell by its live agent status (`Needs you`, `In progress`, `Done`, or neutral `Idle`).
 */
export function TabMiniMap({
  space,
  environmentId,
  coreId,
  lookup,
}: {
  readonly space: LayoutSpace | undefined;
  readonly environmentId: string;
  readonly coreId: string;
  readonly lookup: PaneStatusLookup;
}) {
  const tabs = space?.tabs ?? [];
  if (tabs.length === 0) return null;
  const shown = tabs.slice(0, MAX_MINI_TABS);
  const overflow = tabs.length - shown.length;
  const label = tabs.length === 1 ? "1 tab" : `${tabs.length} tabs`;
  return (
    <View
      accessibilityRole="image"
      accessibilityLabel={label}
      style={styles.miniMap}
      testID={`tab-minimap-${space?.id ?? "none"}`}
    >
      {shown.map((tab) => (
        <View key={tab.id} style={styles.miniTab}>
          <MiniNode node={tab.root} environmentId={environmentId} coreId={coreId} lookup={lookup} />
        </View>
      ))}
      {overflow > 0 && (
        <Text className="text-caption-sm font-medium text-fg-subtle">+{overflow}</Text>
      )}
    </View>
  );
}

function PaneCard({
  pane,
  offlineSnapshot,
  flex,
  current,
  onOpenTerminal,
}: {
  readonly pane: LivePaneDescriptor;
  readonly offlineSnapshot: boolean;
  readonly flex: number;
  readonly current: boolean;
  readonly onOpenTerminal: (
    reference: TerminalReference,
    title: string,
    place?: TerminalPlace,
  ) => void;
}) {
  const colors = useThemeColors();
  const attention = pane.status === "attention";
  const borderStyle = current
    ? { borderWidth: 2, borderColor: colors.lineFocus }
    : attention
      ? { borderWidth: 1, borderColor: colors.statusAttentionRing }
      : { borderWidth: StyleSheet.hairlineWidth, borderColor: colors.lineHair };
  const statusText = offlineSnapshot
    ? "offline"
    : pane.status === "attention"
      ? "waiting for reply"
      : pane.status === "active"
        ? "in progress"
        : pane.status === "done"
          ? "done"
          : pane.live
            ? "idle"
            : "exited";
  const reference = pane.reference;
  const pressable = pane.kind === "terminal" && reference !== undefined && pane.live;

  const content = (
    <>
      <View style={styles.paneHeader}>
        {pane.kind === "file" ? (
          <Icon accessible={false} name="document-text-outline" size={13} color={colors.fgSubtle} />
        ) : (
          <PaneStatusDot
            status={pane.status}
            pingKey={
              reference
                ? `${reference.environmentId}:${reference.coreId}:${reference.terminalId}`
                : undefined
            }
          />
        )}
        <Text className="min-w-0 flex-1 text-label font-semibold text-fg" numberOfLines={1}>
          {pane.title}
        </Text>
      </View>
      <View style={styles.paneBody}>
        {pane.preview && !offlineSnapshot ? (
          <Text className="font-mono text-caption-sm text-fg-terminal" ellipsizeMode="tail">
            {pane.preview}
          </Text>
        ) : (
          <Text className="font-mono text-caption-sm text-fg-subtle" numberOfLines={2}>
            {offlineSnapshot
              ? "Preview unavailable offline"
              : pane.live
                ? "Connected · waiting for output"
                : "Not running"}
          </Text>
        )}
      </View>
      {pane.footer && (
        <View style={styles.paneFooter}>
          <Text
            className="text-caption font-medium"
            style={{ color: attention ? colors[statusColor("attention")] : colors.fgSubtle }}
            numberOfLines={1}
          >
            {pane.footer}
          </Text>
        </View>
      )}
    </>
  );

  if (!pressable) {
    return (
      <View
        accessible
        accessibilityLabel={`${pane.title}, ${pane.footer ?? statusText}`}
        testID={
          pane.kind === "terminal" && reference
            ? `space-pane-${reference.terminalId}`
            : `space-placeholder-${pane.nodeId}`
        }
        style={[styles.paneCard, borderStyle, { flex, backgroundColor: colors.surfaceTerminal }]}
      >
        {content}
      </View>
    );
  }

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${pane.title}, ${statusText}${current ? ", currently viewing" : ""}`}
      accessibilityState={{ selected: current }}
      testID={`space-pane-${reference.terminalId}`}
      onPress={() => onOpenTerminal(reference, pane.title, pane.place)}
      style={({ pressed }) => [
        styles.paneCard,
        borderStyle,
        { flex, backgroundColor: colors.surfaceTerminal },
        pressed && styles.panePressed,
      ]}
    >
      {content}
    </Pressable>
  );
}

function LiveNode({
  node,
  directory,
  environmentId,
  coreId,
  lookup,
  previews,
  offlineSnapshot,
  now,
  currentAddress,
  onOpenTerminal,
}: {
  readonly node: LayoutNode;
  readonly directory: TerminalDirectory | undefined;
  readonly environmentId: string;
  readonly coreId: string;
  readonly lookup: PaneStatusLookup;
  readonly previews: Readonly<Record<string, string>>;
  readonly offlineSnapshot: boolean;
  readonly now: number;
  readonly currentAddress: string | undefined;
  readonly onOpenTerminal: (
    reference: TerminalReference,
    title: string,
    place?: TerminalPlace,
  ) => void;
}) {
  if (node.type === "row" || node.type === "column") {
    const children = node.children ?? [];
    return (
      <View
        style={[
          styles.splitContainer,
          node.type === "row" ? styles.rowDir : styles.colDir,
          styles.liveGap,
          { flex: nodeWeight(node) },
        ]}
      >
        {children.map((child) => (
          <LiveNode
            key={child.id}
            node={child}
            directory={directory}
            environmentId={environmentId}
            coreId={coreId}
            lookup={lookup}
            previews={previews}
            offlineSnapshot={offlineSnapshot}
            now={now}
            currentAddress={currentAddress}
            onOpenTerminal={onOpenTerminal}
          />
        ))}
      </View>
    );
  }
  const pane = describeLayoutPane(node, directory, environmentId, coreId, lookup, previews, now);
  return (
    <PaneCard
      pane={pane}
      offlineSnapshot={offlineSnapshot}
      flex={nodeWeight(node)}
      current={currentAddress !== undefined && pane.reference?.terminalId === currentAddress}
      onOpenTerminal={onOpenTerminal}
    />
  );
}

/**
 * IOSSpaceDetail live pane map (decision 0061): draws the selected tab's panes in their real split geometry
 * with live terminal thumbnails, Needs you attention outline, status footer, and tap-to-open terminal.
 */
export function LivePaneMap({
  root,
  label,
  height,
  directory,
  environmentId,
  coreId,
  lookup,
  previews,
  offlineSnapshot = false,
  now,
  currentAddress,
  onOpenTerminal,
}: {
  readonly root: LayoutNode;
  readonly label: string;
  readonly height: number;
  readonly directory: TerminalDirectory | undefined;
  readonly environmentId: string;
  readonly coreId: string;
  readonly lookup: PaneStatusLookup;
  readonly previews: Readonly<Record<string, string>>;
  readonly offlineSnapshot?: boolean;
  readonly now: number;
  readonly currentAddress?: string;
  readonly onOpenTerminal: (
    reference: TerminalReference,
    title: string,
    place?: TerminalPlace,
  ) => void;
}) {
  return (
    <View accessibilityLabel={label} testID="live-pane-map" style={[styles.liveMap, { height }]}>
      <LiveNode
        node={root}
        directory={directory}
        environmentId={environmentId}
        coreId={coreId}
        lookup={lookup}
        previews={previews}
        offlineSnapshot={offlineSnapshot}
        now={now}
        currentAddress={currentAddress}
        onOpenTerminal={onOpenTerminal}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  splitContainer: { minWidth: 0, minHeight: 0 },
  rowDir: { flexDirection: "row" },
  colDir: { flexDirection: "column" },
  miniMap: { flexDirection: "row", alignItems: "center", gap: 4 },
  miniTab: { width: 30, height: 22, flexDirection: "row" },
  miniGap: { gap: 2 },
  miniCell: { borderRadius: 2, minWidth: 3, minHeight: 3 },
  liveMap: { width: "100%", flexDirection: "row" },
  liveGap: { gap: 6 },
  paneCard: {
    minWidth: 0,
    minHeight: 0,
    borderRadius: 14,
    overflow: "hidden",
    flexDirection: "column",
  },
  panePressed: { opacity: 0.72 },
  paneHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingTop: 9,
    paddingBottom: 5,
  },
  paneBody: {
    flex: 1,
    minHeight: 0,
    paddingHorizontal: 10,
    overflow: "hidden",
  },
  paneFooter: {
    paddingHorizontal: 10,
    paddingTop: 6,
    paddingBottom: 9,
  },
  idleDot: {
    width: 7,
    height: 7,
    borderRadius: 999,
    borderWidth: 1.5,
  },
});
