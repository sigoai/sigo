// Mobile detail page descriptors: first-frame native bars and the Space detail host.
import { NEW_BOT_CONVERSATION } from "@sigo/bots/contract";
import { useStore } from "@sigo/state/react";
import type { TerminalReference } from "@sigo/terminals/contract";
import { SafeAreaView } from "react-native-safe-area-context";

import { OutsideScreen } from "./account/outside-screen.tsx";
import { SpaceDetailScreen } from "./account/space-detail-screen.tsx";
import { spaceDetailPageHeader } from "./account/space-detail.tsx";
import { isOutsideTarget, OUTSIDE_NAME, type SpacePageTarget } from "./account/space-target.ts";
import { BotChatScreen, type BotChatScreenProps } from "./bots/bot-chat-screen.tsx";
import { useBotComputer } from "./bots/bot-computer.ts";
import {
  BotConversationsScreen,
  type BotConversationsScreenProps,
} from "./bots/bot-conversations-screen.tsx";
import { accountInboxesStore } from "./inbox/account-inboxes-store.ts";
import type { InlineQuickReply } from "./inbox/inbox-screen.tsx";
import { terminalPlace } from "./inbox/inbox-view.ts";
import { isBotPage, type MobileDetailEntry } from "./mobile-navigation.ts";
import { hiddenHeaderConfig } from "./page-header/native-header-config.tsx";
import type { PageHeader } from "./page-header/page-header.ts";
import { InlineReplyPanel } from "./sigo-terminal-screen.tsx";
import { terminalPageHeader } from "./split/terminal-page-header.tsx";
import {
  terminalLink,
  terminalPlaceSubtitle,
  type TerminalLink,
  type TerminalPlace,
} from "./terminal-link.ts";

export const HIDDEN_SPLIT_ROOT_HEADER = hiddenHeaderConfig();

/** iPad sidebar column bar: Inbox is the column's main list (the Bots and Spaces sections sit around it). */
export const SIDEBAR_HEADER: PageHeader = { title: "Inbox", titleMode: "large" };
/** iPad detail column with nothing selected: an empty pinned bar keeps both column tops aligned. */
export const EMPTY_DETAIL_HEADER: PageHeader = { title: "", hideBackButton: true };

/**
 * First-frame native bar of a detail page (decision 0126), shared by the phone stack and the iPad detail column, so
 * measured content (the PTY viewport) never jumps: Terminal (SIGO-661) refines it with the live title and More; Bot chat (SIGO-659) adds the Bot name capsule.
 */
export function detailPageHeader(entry: MobileDetailEntry): PageHeader {
  if (entry.kind === "explainer" || entry.kind === "explainer-list")
    return {
      title: entry.target?.review ? "What readers will see" : "Explainers",
      contentBehindBar: false,
    };
  if (entry.kind === "bot-conversations") return { title: "Conversations" };
  if (entry.kind === "bot-conversation" && entry.conversation === NEW_BOT_CONVERSATION)
    return { title: "New conversation" };
  if (entry.kind === "bot" || entry.kind === "bot-conversation")
    return { title: entry.name ?? "Bot" };
  if (entry.kind === "changes")
    return terminalPageHeader({
      title: entry.path?.split("/").at(-1) ?? "Changes",
      subtitle: entry.path ?? entry.title,
    });
  if (entry.kind === "space") {
    if (isOutsideTarget(entry.target))
      return spaceDetailPageHeader({ title: OUTSIDE_NAME, subtitle: entry.target.computerName });
    const subtitle = [entry.target.branch, entry.target.computerName].filter(Boolean).join(" · ");
    return spaceDetailPageHeader({ title: entry.target.spaceName, subtitle });
  }
  return terminalPageHeader({
    title: entry.title ?? entry.link.reference.terminalId,
    subtitle: terminalPlaceSubtitle(
      entry.place,
      entry.link.reference.terminalId,
      entry.link.reference.coreId,
    ),
  });
}

/** The computer of the page that is on top, if it is a page of one. */
export function detailEnvironmentId(entry: MobileDetailEntry | undefined): string | undefined {
  if (entry?.kind === "terminal") return entry.link.reference.environmentId;
  if (entry?.kind === "space") return entry.target.environmentId;
  return isBotPage(entry) ? entry.ref.environmentId : undefined;
}

export function BotDetailScreenHost(props: Omit<BotChatScreenProps, "environmentName" | "online">) {
  const computer = useBotComputer(props.service, props.environmentId);
  return <BotChatScreen {...props} environmentName={computer.name} online={computer.online} />;
}

export function BotConversationsScreenHost(
  props: Omit<BotConversationsScreenProps, "environmentName" | "online">,
) {
  const computer = useBotComputer(props.service, props.environmentId);
  return (
    <BotConversationsScreen {...props} environmentName={computer.name} online={computer.online} />
  );
}

export function SpaceDetailScreenHost({
  service,
  target,
  active,
  networkEpoch,
  onBack,
  onOpenTerminal,
}: {
  readonly service: URL;
  readonly target: SpacePageTarget;
  readonly active: boolean;
  readonly networkEpoch: number;
  readonly onBack: () => void;
  readonly onOpenTerminal: (
    reference: TerminalReference,
    title: string,
    place?: TerminalPlace,
  ) => void;
}) {
  const inboxes = useStore(accountInboxesStore, (value) => value);
  const page = { service, inboxes, active, networkEpoch, onOpenTerminal };
  return isOutsideTarget(target) ? (
    <OutsideScreen target={target} {...page} />
  ) : (
    <SpaceDetailScreen target={target} onBack={onBack} {...page} />
  );
}

export function MobileInlineReply({
  service,
  reply,
  onClose,
  onOpenTerminal,
}: {
  service: URL;
  reply: InlineQuickReply;
  onClose: () => void;
  onOpenTerminal: (
    link: TerminalLink,
    viaInbox: boolean,
    title: string,
    place?: TerminalPlace,
  ) => void;
}) {
  const { reference, title } = reply.entry;
  return (
    <SafeAreaView className="flex-1" edges={["top"]}>
      <InlineReplyPanel
        service={service}
        reply={reply}
        onClose={onClose}
        onOpenTerminal={() =>
          onOpenTerminal(
            terminalLink(service, reference.environmentId, reference),
            true,
            title,
            terminalPlace(reply.entry, reply.computerName),
          )
        }
      />
    </SafeAreaView>
  );
}
