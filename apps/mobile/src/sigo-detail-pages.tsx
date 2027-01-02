// Mobile detail page descriptors: first-frame native bars.
import { readBotPlaceLink } from "@sigo/bots/contract";
import { NEW_BOT_CONVERSATION } from "@sigo/bots/contract";
import { shownTitle } from "@sigo/terminals/contract";

import type { BotChatScreenProps } from "./bots/bot-chat-props.ts";
import { BotChatScreen } from "./bots/bot-chat-screen.tsx";
import { useBotComputer } from "./bots/bot-computer.ts";
import {
  BotConversationsScreen,
  type BotConversationsScreenProps,
} from "./bots/bot-conversations-screen.tsx";
import { isBotPage, type MobileDetailEntry } from "./mobile-navigation.ts";
import { hiddenHeaderConfig } from "./page-header/native-header-config.tsx";
import type { PageHeader } from "./page-header/page-header.ts";
import { terminalPageHeader } from "./split/terminal-page-header.tsx";
import { terminalPlaceSubtitle } from "./terminal-link.ts";
import { useNextWaiting, type NextUp } from "./terminal-next.tsx";
import { ChatLinkContext } from "./ui/patterns/chat-thread/chatLinks.ts";

export const HIDDEN_SPLIT_ROOT_HEADER = hiddenHeaderConfig();

/** iPad detail column with nothing selected: an empty pinned bar keeps both column tops aligned. */
export const EMPTY_DETAIL_HEADER: PageHeader = { title: "", hideBackButton: true };

/**
 * First-frame native bar of a detail page (decision 0126), shared by the phone stack and the iPad detail column, so
 * measured content (the PTY viewport) never jumps: Terminal (SIGO-661) refines it with the live title and More; Bot chat (SIGO-659) adds the Bot name capsule.
 */
export function detailPageHeader(entry: MobileDetailEntry): PageHeader {
  if (entry.kind === "explainer" || entry.kind === "explainer-list")
    return {
      title:
        entry.target && "review" in entry.target && entry.target.review
          ? "What readers will see"
          : "Explainers",
      contentBehindBar: false,
    };
  if (entry.kind === "bot-conversations") return { title: "Conversations" };
  if (entry.kind === "bot-conversation" && entry.conversation === NEW_BOT_CONVERSATION)
    return { title: "New conversation" };
  if (entry.kind === "bot" || entry.kind === "bot-conversation")
    return { title: entry.name ?? "Bot" };
  if (entry.kind === "changes")
    return {
      ...terminalPageHeader({ title: shownTitle(entry.title), subtitle: "" }),
      ground: "grouped",
    };
  return terminalPageHeader({
    title: shownTitle(entry.title ?? entry.link.reference.terminalId),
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
  return isBotPage(entry) ? entry.ref.environmentId : undefined;
}

export function BotDetailScreenHost({
  onNext,
  ...props
}: Omit<BotChatScreenProps, "environmentName" | "online" | "next"> & {
  readonly onNext: (next: NextUp) => void;
}) {
  const computer = useBotComputer(props.service, props.environmentId);
  const next = useNextWaiting(
    { bot: { environmentId: props.environmentId, botId: props.botId } },
    onNext,
  );
  /** What the Bot wrote can lead to another place in its own conversations. */
  function openHere(href: string): boolean {
    const link = readBotPlaceLink(href);
    if (link?.ref.environmentId !== props.environmentId || link.ref.botId !== props.botId)
      return false;
    props.routes.goTo(link.place);
    return true;
  }
  return (
    <ChatLinkContext value={openHere}>
      <BotChatScreen
        {...props}
        environmentName={computer.name}
        online={computer.online}
        next={next}
      />
    </ChatLinkContext>
  );
}

export function BotConversationsScreenHost(
  props: Omit<BotConversationsScreenProps, "environmentName" | "online">,
) {
  const computer = useBotComputer(props.service, props.environmentId);
  return (
    <BotConversationsScreen {...props} environmentName={computer.name} online={computer.online} />
  );
}
