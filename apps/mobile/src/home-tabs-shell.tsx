import type { TerminalReference } from "@sigo/terminals/contract";
// Home tab shell: native phone bottom tabs or the iPad split sidebar, with the settings sheet above them.
import type { ComponentProps, ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import type { OpenedSpaceTarget } from "./account/space-target.ts";
import type { IndexedSpace } from "./account/spaces-home.tsx";
import type { BackAction } from "./page-header/page-header.ts";
import { SettingsScreen } from "./settings/settings-screen.tsx";
import { SplitSidebar } from "./split/split-sidebar.tsx";
import type { TerminalPlace } from "./terminal-link.ts";
import { HomeTabBar, type TabBarItem } from "./ui/index.ts";

export type HomeTabKey = "inbox" | "bots" | "spaces";

function tabItems(attention: number): TabBarItem<HomeTabKey>[] {
  return [
    {
      key: "inbox",
      label: "Inbox",
      icon: { sf: "tray.fill", md: "inbox" },
      badge: attention,
      badgeLabel: `${attention} needs you`,
    },
    {
      key: "bots",
      label: "Bots",
      icon: { sf: "circle.hexagongrid.fill", md: "hub" },
    },
    { key: "spaces", label: "Spaces", icon: { sf: "square.stack.fill", md: "view_agenda" } },
  ];
}

export interface HomeTabsShellProps {
  readonly settingsOpen: boolean;
  readonly service: URL;
  readonly account: ComponentProps<typeof SettingsScreen>["account"];
  readonly computers: ComponentProps<typeof SettingsScreen>["computers"];
  readonly readAt: ComponentProps<typeof SettingsScreen>["readAt"];
  readonly inboxes: ComponentProps<typeof SettingsScreen>["inboxes"];
  readonly onCloseSettings: () => void;
  readonly onOpenAccount: ComponentProps<typeof SettingsScreen>["onOpenAccount"];
  readonly onSignOut: ComponentProps<typeof SettingsScreen>["onSignOut"];
  readonly onDeleteAccount: ComponentProps<typeof SettingsScreen>["onDeleteAccount"];
  readonly split: boolean;
  readonly tab: HomeTabKey;
  readonly attention: number;
  readonly onTab: (tab: HomeTabKey) => void;
  readonly inbox: ReactNode;
  readonly botsTab: ReactNode;
  readonly spacesNode: ReactNode;
  readonly spacesTabNode: ReactNode;
  readonly indexedSpaces: readonly IndexedSpace[] | undefined;
  readonly spacesOpen: boolean;
  readonly onSpacesOpen: (open: boolean) => void;
  readonly spacesBack: BackAction | undefined;
  readonly openSpace: ((target: OpenedSpaceTarget) => void) | undefined;
  readonly openTerminal: (
    reference: TerminalReference,
    title?: string,
    place?: TerminalPlace,
  ) => void;
  readonly onOpenComputer: (computer: { id: string; name: string }) => void;
}

export function HomeTabsShell(props: HomeTabsShellProps) {
  return (
    <>
      {/* Settings is a native sheet over the mounted tabs (decision 0126), so filters and expansion state survive. */}
      {props.settingsOpen && (
        <SettingsScreen
          service={props.service}
          account={props.account}
          computers={props.computers}
          readAt={props.readAt}
          inboxes={props.inboxes}
          onDone={props.onCloseSettings}
          onOpenAccount={props.onOpenAccount}
          onOpenComputer={props.onOpenComputer}
          onOpenTerminal={(reference, title) => {
            props.onCloseSettings();
            props.openTerminal(reference, title);
          }}
          onSignOut={props.onSignOut}
          onDeleteAccount={props.onDeleteAccount}
        />
      )}
      <View style={styles.root}>
        {!props.split ? (
          <HomeTabBar
            items={tabItems(props.attention)}
            selected={props.tab}
            onSelect={props.onTab}
            inbox={props.inbox}
            // Every tab root is a single-item native stack (decision 0126); Bots and Spaces host their own.
            bots={props.botsTab}
            spaces={props.spacesTabNode}
          />
        ) : (
          <SplitSidebar
            inboxes={props.inboxes}
            indexedSpaces={props.indexedSpaces}
            inbox={props.inbox}
            spacesNode={props.spacesNode}
            spacesOpen={props.spacesOpen}
            onSpacesOpen={props.onSpacesOpen}
            spacesBack={props.spacesBack}
            onOpenSpace={props.openSpace}
            onOpenTerminal={props.openTerminal}
            onOpenComputer={props.onOpenComputer}
          />
        )}
      </View>
    </>
  );
}

const styles = StyleSheet.create({ root: { flex: 1 } });
