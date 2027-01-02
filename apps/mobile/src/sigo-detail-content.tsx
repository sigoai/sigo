// Mobile detail content: Bot, terminal and Changes pages for the phone stack and the column of what is open.
import { NEW_BOT_CONVERSATION } from "@sigo/bots/contract";
import { sameTerminalReference, type TerminalReference } from "@sigo/terminals/contract";
import { lazy, Suspense, use } from "react";

import { MobileExplainerContext } from "./explainers/explainer-context.ts";
import { showComputer } from "./inbox/terminals-space-store.ts";
import { isBotPage, type MobileDetailEntry } from "./mobile-navigation.ts";
import { BotConversationsScreenHost, BotDetailScreenHost } from "./sigo-detail-pages.tsx";
import type { useMobileNavigationActions } from "./sigo-navigation-actions.ts";
import { TerminalScreen } from "./sigo-terminal-screen.tsx";
import { TerminalChangesScreen } from "./terminal-changes.tsx";
import type { TerminalPlace } from "./terminal-link.ts";
import type { NextUp } from "./terminal-next.tsx";

const MobileExplainerScreen = lazy(async () => ({
  default: (await import("./explainers/explainer-screen.tsx")).MobileExplainerScreen,
}));

export interface DetailContentProps {
  readonly entry: MobileDetailEntry;
  readonly isTop: boolean;
  /** Its terminal is under it, and not only the list. */
  readonly overTerminal: boolean;
  readonly entryVisible: boolean;
  readonly service: URL | undefined;
  readonly split: boolean;
  readonly foregroundActive: boolean;
  readonly pushPending: boolean;
  readonly networkEpoch: number;
  readonly now: number;
  readonly resume: number;
  readonly headerHidden: boolean;
  readonly onPopDetail: () => void;
  readonly onGoToInbox: () => void;
  readonly terminalDetails: {
    readonly openChanges: (title: string, path?: string) => void;
    readonly selectPane: (
      reference: TerminalReference,
      title: string,
      place?: TerminalPlace,
    ) => void;
  };
  readonly botPages: ReturnType<typeof useMobileNavigationActions>["botPages"];
  readonly onOpenBot: (id: string, environmentId: string) => void;
  /** Opens who waits next. */
  readonly onNext: (next: NextUp) => void;
  readonly onOpenBotTerminal: (reference: TerminalReference, title?: string) => void;
  readonly onViewing: (
    next: (previous: TerminalReference | undefined) => TerminalReference | undefined,
  ) => void;
}

export function DetailContent(props: DetailContentProps) {
  const {
    entry,
    isTop,
    overTerminal,
    entryVisible,
    service,
    split,
    foregroundActive,
    pushPending,
    networkEpoch,
    now,
    resume,
    headerHidden,
    onPopDetail,
    onGoToInbox,
    terminalDetails,
    botPages,
    onNext,
    onOpenBotTerminal,
    onViewing,
  } = props;

  const explainers = use(MobileExplainerContext);
  if (entry.kind === "explainer" || entry.kind === "explainer-list") {
    const explainerService = entry.kind === "explainer" ? service : explainers?.service;
    return explainerService ? (
      <Suspense fallback={null}>
        <MobileExplainerScreen
          service={explainerService}
          target={entry.target}
          onCloseReview={onPopDetail}
          openTerminal={(reference) => onOpenBotTerminal(reference)}
        />
      </Suspense>
    ) : null;
  }
  if (isBotPage(entry)) {
    if (!service) return null;
    const { ref, key } = entry;
    const page = {
      service,
      environmentId: ref.environmentId,
      botId: ref.botId,
      active: foregroundActive && entryVisible,
      now,
    };
    if (entry.kind === "bot-conversations")
      return (
        <BotConversationsScreenHost
          {...page}
          onOpenMain={onPopDetail}
          onOpen={(conversation) => botPages.open(ref, conversation)}
          onNew={() => botPages.open(ref, NEW_BOT_CONVERSATION)}
        />
      );
    return (
      <BotDetailScreenHost
        {...page}
        {...(entry.kind === "bot"
          ? {
              initialOutside: ref.outsideId,
              conversationGone: entry.conversationGone,
              task: entry.task,
            }
          : { conversation: entry.conversation })}
        routes={{
          openList: botPages.openList,
          opened: (conversation) => botPages.opened(key, conversation),
          moveTo: (conversation) => botPages.moveTo(key, conversation),
          goTo: (place) =>
            botPages.goTo({ environmentId: ref.environmentId, botId: ref.botId }, place),
          gone: () => botPages.gone(key),
          showTask: (taskId) => botPages.showTask(key, taskId),
          leave: () => botPages.leave(key),
        }}
        decision={entry.decision}
        link={entry.link}
        botName={entry.name}
        onOpenTerminal={(reference, title) => onOpenBotTerminal(reference, title)}
        onOpenBot={(id) => props.onOpenBot(id, ref.environmentId)}
        onDeleted={onPopDetail}
        onHome={split ? undefined : onGoToInbox}
        onNext={onNext}
      />
    );
  }
  if (entry.kind === "changes") {
    return (
      <TerminalChangesScreen
        entry={entry}
        active={foregroundActive && isTop}
        onBack={overTerminal ? onPopDetail : undefined}
      />
    );
  }
  return (
    <TerminalScreen
      link={entry.link}
      title={entry.title ?? entry.link.reference.terminalId}
      place={entry.place}
      active={foregroundActive && isTop && !pushPending}
      resume={resume}
      networkEpoch={networkEpoch}
      onViewing={(viewing) =>
        onViewing((previous) =>
          viewing
            ? entry.link.reference
            : previous && sameTerminalReference(entry.link.reference, previous)
              ? undefined
              : previous,
        )
      }
      tablet={split}
      headerHidden={headerHidden}
      visible={entryVisible}
      onInbox={onGoToInbox}
      onSpaces={() => {
        showComputer(entry.link.environmentId);
        onGoToInbox();
      }}
      onOpenChanges={terminalDetails.openChanges}
      onSelectPane={terminalDetails.selectPane}
      onNext={onNext}
      now={now}
    />
  );
}
