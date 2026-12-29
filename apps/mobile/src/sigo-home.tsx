// Mobile home composition: AccountHome for a selected service, or the connect-a-service form.
import { sameTerminalReference, type TerminalReference } from "@sigo/terminals/contract";
import type { ComponentProps } from "react";
import { Text, View } from "react-native";

import { AccountHome, type OpenedComputer } from "./account/account-home.tsx";
import { ServiceForm } from "./account/service-switch.tsx";
import type { SelectedBotRef } from "./bots/bots-list-screen.tsx";
import type { InboxVerification, InlineQuickReply } from "./inbox/inbox-screen.tsx";
import type { MobileDetailEntry } from "./mobile-navigation.ts";
import { sigoStyles as styles } from "./sigo-styles.ts";
import type { TerminalPlace } from "./terminal-link.ts";
import { Card } from "./ui/index.ts";
import { accountHomeContainerProps } from "./workspaces/account-home-container-props.ts";

type TerminalDetail = Extract<MobileDetailEntry, { readonly kind: "terminal" }>;
type BotDetail = Extract<MobileDetailEntry, { readonly kind: "bot" }>;

export interface MobileHomeProps {
  readonly service: URL | undefined;
  readonly split: boolean;
  readonly foregroundActive: boolean;
  readonly currentEnvironmentId?: string | undefined;
  readonly spacesActive: boolean;
  readonly inboxActive: boolean;
  readonly spacesOpen: boolean;
  readonly networkEpoch: number;
  readonly tab: ComponentProps<typeof AccountHome>["tab"];
  readonly terminalVisible: boolean;
  readonly topTerminal: TerminalDetail | undefined;
  readonly topBot: BotDetail | undefined;
  readonly viewed: TerminalReference | undefined;
  readonly inlineReplyEnabled: boolean;
  readonly verification: InboxVerification | undefined;
  readonly pairedComputer: OpenedComputer | undefined;
  readonly pairedNonce: number;
  readonly activeContainer: { readonly id: string; readonly name: string } | undefined;
  readonly onTab: ComponentProps<typeof AccountHome>["onTab"];
  readonly onSpacesOpen: (open: boolean) => void;
  readonly onInlineReply: ((reply: InlineQuickReply) => void) | undefined;
  readonly onScan: () => void;
  readonly onChangeService: ComponentProps<typeof AccountHome>["onChangeService"];
  readonly onSignedIn: (signedIn: boolean) => void;
  readonly onViewerChange: ComponentProps<typeof AccountHome>["onViewerChange"];
  readonly onContainerJoined: (container: { readonly id: string; readonly name: string }) => void;
  readonly onOpenContainerJoin: ComponentProps<typeof AccountHome>["onOpenWorkspaceJoin"];
  readonly onContainerRemoved: ComponentProps<typeof AccountHome>["onActiveWorkspaceRemoved"];
  readonly onOpenTask: ComponentProps<typeof AccountHome>["onOpenTask"];
  readonly onOpenBot: (ref: SelectedBotRef) => void;
  readonly onOpenSpace: ComponentProps<typeof AccountHome>["onOpenSpace"];
  readonly onOpenTerminal: (
    reference: TerminalReference,
    viaInbox: boolean,
    title: string | undefined,
    place: TerminalPlace | undefined,
  ) => void;
}

export function MobileHome(props: MobileHomeProps) {
  const { service } = props;
  if (!service) {
    return (
      <View style={styles.screen}>
        <View style={styles.form}>
          <Card className="gap-3">
            <Text accessibilityRole="header" className="text-title-lg font-semibold text-fg">
              Connect to a Sigo service
            </Text>
            <ServiceForm onChoose={props.onChangeService} />
          </Card>
        </View>
      </View>
    );
  }
  const terminal = props.topTerminal;
  return (
    <AccountHome
      key={`${service.origin}:${props.pairedNonce}`}
      service={service}
      split={props.split}
      selected={props.split && props.terminalVisible ? terminal?.link.reference : undefined}
      currentEnvironmentId={props.currentEnvironmentId}
      selectedBot={props.split && props.topBot ? props.topBot.ref : undefined}
      viewed={
        props.terminalVisible &&
        terminal &&
        props.viewed &&
        sameTerminalReference(terminal.link.reference, props.viewed)
          ? props.viewed
          : undefined
      }
      onInlineReply={props.inlineReplyEnabled ? props.onInlineReply : undefined}
      active={props.foregroundActive}
      spacesActive={props.spacesActive}
      inboxActive={props.inboxActive}
      networkEpoch={props.networkEpoch}
      spacesOpen={props.spacesOpen}
      onSpacesOpen={props.onSpacesOpen}
      tab={props.tab}
      onTab={props.onTab}
      verification={props.verification}
      initialComputer={props.pairedComputer}
      onScan={props.onScan}
      onChangeService={props.onChangeService}
      onSignedIn={props.onSignedIn}
      onViewerChange={props.onViewerChange}
      {...accountHomeContainerProps({
        active: props.activeContainer,
        onJoined: props.onContainerJoined,
        onOpenJoin: props.onOpenContainerJoin,
        onRemoved: props.onContainerRemoved,
      })}
      onOpenTask={props.onOpenTask}
      onOpenBot={props.onOpenBot}
      onOpenSpace={props.onOpenSpace}
      onOpenTerminal={(reference, viaInbox, title, place) =>
        props.onOpenTerminal(reference, viaInbox ?? false, title, place)
      }
    />
  );
}
