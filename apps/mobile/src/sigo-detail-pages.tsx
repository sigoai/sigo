// Mobile detail page descriptors: first-frame native bars.
import type { BotChatScreenProps } from "./bots/bot-chat-props.ts";
import { BotChatScreen } from "./bots/bot-chat-screen.tsx";
import { useBotComputer } from "./bots/bot-computer.ts";
import type { MobileDetailEntry } from "./mobile-navigation.ts";
import { hiddenHeaderConfig } from "./page-header/native-header-config.tsx";
import type { PageHeader } from "./page-header/page-header.ts";
import { terminalPageHeader } from "./split/terminal-page-header.tsx";
import { terminalPlaceSubtitle } from "./terminal-link.ts";
import { useNextWaiting, type NextUp } from "./terminal-next.tsx";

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
      title: entry.target?.review ? "What readers will see" : "Explainers",
      contentBehindBar: false,
    };
  if (entry.kind === "bot") return { title: entry.name ?? "Bot" };
  if (entry.kind === "changes")
    return {
      ...terminalPageHeader({ title: entry.title, subtitle: "" }),
      ground: "grouped",
    };
  return terminalPageHeader({
    title: entry.title ?? entry.link.reference.terminalId,
    subtitle: terminalPlaceSubtitle(
      entry.place,
      entry.link.reference.terminalId,
      entry.link.reference.coreId,
    ),
  });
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
  return (
    <BotChatScreen
      {...props}
      environmentName={computer.name}
      online={computer.online}
      next={next}
    />
  );
}
