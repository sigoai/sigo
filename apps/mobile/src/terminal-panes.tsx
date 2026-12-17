import {
  isFilePane,
  isTerminalPane,
  nodeFiles,
  nodeTerminals,
  type LayoutNode,
} from "@sigo/layout/contract";
import { useStore } from "@sigo/state/react";
import { tabLabel, type TerminalDirectory, type TerminalReference } from "@sigo/terminals/contract";
import { useState } from "react";
import { Platform, Pressable, Text, View } from "react-native";

import { buildPaneStatusLookup } from "./account/pane-geometry.ts";
import { LivePaneMap, TabMiniMap } from "./account/pane-map.tsx";
import { terminalLabel, terminalPlaceOf } from "./account/space-views.ts";
import { useComputerLayouts } from "./account/use-computer-layouts.ts";
import { useTerminalPreviews } from "./account/use-terminal-previews.ts";
import type { EnvironmentConnection } from "./environment/connection.ts";
import { accountInboxesStore } from "./inbox/account-inboxes-store.ts";
import type { TerminalPlace } from "./terminal-link.ts";
import type { TerminalDestinations } from "./terminal-tools-menu.tsx";
import { Sheet, SheetHeader, SheetScrollView, useSheet } from "./ui/index.ts";

function paneLeaves(node: LayoutNode): LayoutNode[] {
  if (node.type === "row" || node.type === "column")
    return (node.children ?? []).flatMap(paneLeaves);
  return isTerminalPane(node) || isFilePane(node) ? [node] : [];
}

export function useTerminalPanes({
  environment,
  reference,
  directory,
  enabled,
  onSelect,
  now,
}: {
  readonly environment: EnvironmentConnection;
  readonly reference: TerminalReference;
  readonly directory: TerminalDirectory | undefined;
  readonly enabled: boolean;
  readonly onSelect: (reference: TerminalReference, title: string, place?: TerminalPlace) => void;
  readonly now: number;
}) {
  const { terminalId: address, coreId, environmentId } = reference;
  const [visible, setVisible] = useState(false);
  const sheet = useSheet<string>();
  const core =
    Platform.OS === "ios" ? directory?.cores.find((core) => core.coreId === coreId) : undefined;
  const layouts = useComputerLayouts(
    environment,
    core ? [core] : [],
    enabled && core !== undefined,
  );
  const inboxes = useStore(accountInboxesStore, (value) => value);
  const lookup = buildPaneStatusLookup(inboxes);
  const spaces = layouts.views[0]?.value?.spaces ?? [];
  const space = spaces.find((space) =>
    space.tabs.some((tab) => nodeTerminals(tab.root).includes(address)),
  );
  const tab = space?.tabs.find((tab) => nodeTerminals(tab.root).includes(address));
  const terminals = core?.terminals ?? [];
  const addresses = tab ? nodeTerminals(tab.root) : [];
  const leaves = tab ? paneLeaves(tab.root) : [];
  const count = leaves.length;
  const otherTabs = space?.tabs.filter((other) => other.id !== tab?.id) ?? [];
  const currentIndex = addresses.indexOf(address);
  const live = new Set(
    terminals
      .filter((terminal) => terminal.state === "live")
      .map((terminal) => terminal.terminalId),
  );
  const previewReferences = addresses
    .filter((candidate) => live.has(candidate))
    .map((terminalId) => ({ terminalId, coreId, environmentId }));
  const { previews } = useTerminalPreviews(environment, previewReferences, enabled && visible);

  function select(next: string) {
    if (next === address) return;
    const terminal = terminals.find(
      (terminal) => terminal.terminalId === next && terminal.state === "live",
    );
    if (!terminal) return;
    onSelect(
      { terminalId: next, coreId, environmentId },
      terminalLabel(terminal),
      terminalPlaceOf(terminal, directory?.name ?? ""),
    );
  }

  async function present() {
    setVisible(true);
    try {
      const result = await sheet.present();
      if (result.status === "confirmed") select(result.value);
    } finally {
      setVisible(false);
    }
  }

  const open = () => void present();
  const menu: TerminalDestinations["panes"] =
    count > 1 || otherTabs.length > 0 ? { count, open } : undefined;
  const dots =
    count > 1
      ? {
          dots: leaves.map((leaf) => {
            const terminal = isTerminalPane(leaf) ? leaf.content?.terminal : undefined;
            return {
              id: leaf.id,
              current: terminal === address,
              attention:
                terminal !== undefined &&
                lookup.statusOf(environmentId, coreId, terminal) === "attention",
            };
          }),
          open,
          swipe: (direction: number) => {
            const next = addresses[currentIndex + direction];
            if (next !== undefined) select(next);
          },
        }
      : undefined;
  const content =
    tab && space ? (
      <Sheet controller={sheet} testID="terminal-pane-map">
        <SheetHeader
          close={false}
          title={tabLabel({ name: tab.name, panes: addresses }, terminals)}
          rightIcon={{ icon: "close", label: "Close", onPress: sheet.cancel }}
        />
        <SheetScrollView underHeader contentContainerClassName="gap-4 px-4 pb-4">
          <Text className="text-label text-fg-subtle">
            {count} {count === 1 ? "pane" : "panes"}
          </Text>
          <LivePaneMap
            root={tab.root}
            label="Panes in tab"
            height={250}
            directory={directory}
            environmentId={environmentId}
            coreId={coreId}
            currentAddress={address}
            lookup={lookup}
            previews={previews}
            now={now}
            onOpenTerminal={(target) => sheet.confirm(target.terminalId)}
          />
          <Text className="text-label text-fg-subtle">
            Thumbnails update live.
            {dots && " Swipe left or right on the title of the terminal page to switch panes too."}
          </Text>
          {otherTabs.length > 0 && (
            <View className="gap-2">
              <Text className="text-title font-semibold text-fg">Other tabs in the same Space</Text>
              <View className="rounded-2xl overflow-hidden bg-surface-card">
                {otherTabs.map((other) => {
                  const tabAddresses = nodeTerminals(other.root);
                  const first = tabAddresses.find((candidate) => live.has(candidate));
                  return (
                    <Pressable
                      key={other.id}
                      accessibilityRole="button"
                      disabled={first === undefined}
                      onPress={() => first !== undefined && sheet.confirm(first)}
                      className="min-h-14 flex-row items-center gap-4 border-b border-line-hair px-4 py-2"
                    >
                      <TabMiniMap
                        space={{ ...space, tabs: [other] }}
                        environmentId={environmentId}
                        coreId={coreId}
                        lookup={lookup}
                      />
                      <Text className="flex-1 text-label text-fg">
                        {tabLabel({ name: other.name, panes: tabAddresses }, terminals)}
                      </Text>
                      <Text className="text-caption text-fg-subtle">
                        {tabAddresses.length + nodeFiles(other.root).length}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          )}
        </SheetScrollView>
      </Sheet>
    ) : null;
  return { menu, dots, content };
}
