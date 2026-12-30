// Mobile detail content: Space, Bot, and terminal detail pages for the phone stack and iPad detail column.
import { NEW_BOT_CONVERSATION } from "@sigo/bots/contract";
import { sameTerminalReference, type TerminalReference } from "@sigo/terminals/contract";
import { lazy, Suspense, use } from "react";

import { MobileExplainerContext } from "./explainers/explainer-context.ts";
import { isBotPage, type MobileDetailEntry } from "./mobile-navigation.ts";
import { PageHeaderDeclaration } from "./page-header/page-header-slot.tsx";
import type { PageHeaderButton } from "./page-header/page-header.ts";
import {
  BotConversationsScreenHost,
  BotDetailScreenHost,
  detailPageHeader,
  SpaceDetailScreenHost,
} from "./sigo-detail-pages.tsx";
import type { useMobileNavigationActions } from "./sigo-navigation-actions.ts";
import { TerminalScreen } from "./sigo-terminal-screen.tsx";
import { TerminalChangesScreen } from "./terminal-changes.tsx";
import type { TerminalPlace } from "./terminal-link.ts";

const MobileExplainerScreen = lazy(async () => ({
  default: (await import("./explainers/explainer-screen.tsx")).MobileExplainerScreen,
}));

export interface DetailContentProps {
  readonly entry: MobileDetailEntry;
  readonly isTop: boolean;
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
  readonly onGoToSpaces: () => void;
  readonly terminalDetails: {
    readonly openChanges: (title: string, path?: string) => void;
    readonly openDiff: (path: string) => void;
    readonly selectPane: (
      reference: TerminalReference,
      title: string,
      place?: TerminalPlace,
    ) => void;
  };
  readonly botPages: ReturnType<typeof useMobileNavigationActions>["botPages"];
  readonly onOpenBotTerminal: (reference: TerminalReference, title?: string) => void;
  readonly onOpenSpaceTerminal: (
    reference: TerminalReference,
    title: string | undefined,
    place: TerminalPlace | undefined,
  ) => void;
  readonly onViewing: (
    next: (previous: TerminalReference | undefined) => TerminalReference | undefined,
  ) => void;
}

/** The right column of a wide screen has no system Back; a page that was pushed there brings this one. */
const columnBack = (onPress: () => void): PageHeaderButton => ({
  kind: "button",
  icon: "chevron-back",
  accessibilityLabel: "Back",
  onPress,
});

export function DetailContent(props: DetailContentProps) {
  const {
    entry,
    isTop,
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
    onGoToSpaces,
    terminalDetails,
    botPages,
    onOpenBotTerminal,
    onOpenSpaceTerminal,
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
          onBack={split ? onPopDetail : undefined}
          onCloseReview={onPopDetail}
          openTerminal={(reference) => onOpenSpaceTerminal(reference, undefined, undefined)}
        />
      </Suspense>
    ) : null;
  }
  if (entry.kind === "space") {
    if (!service) return null;
    return (
      <SpaceDetailScreenHost
        service={service}
        target={entry.target}
        active={foregroundActive && entryVisible}
        networkEpoch={networkEpoch}
        onBack={onPopDetail}
        onOpenTerminal={(reference, title, place) => onOpenSpaceTerminal(reference, title, place)}
      />
    );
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
    // On a wide screen these pages stand in the right column, which has no Back of its own (decision 0238).
    const back = split && entry.kind !== "bot" && (
      <PageHeaderDeclaration header={{ left: [columnBack(onPopDetail)] }} />
    );
    if (entry.kind === "bot-conversations")
      return (
        <>
          {back}
          <BotConversationsScreenHost
            {...page}
            onOpenMain={onPopDetail}
            onOpen={(conversation) => botPages.open(ref, conversation)}
            onNew={() => botPages.open(ref, NEW_BOT_CONVERSATION)}
          />
        </>
      );
    return (
      <>
        {back}
        <BotDetailScreenHost
          {...page}
          {...(entry.kind === "bot"
            ? { initialOutside: ref.outsideId, conversationGone: entry.conversationGone }
            : { conversation: entry.conversation })}
          routes={{
            openList: botPages.openList,
            opened: (conversation) => botPages.opened(key, conversation),
            moveTo: (conversation) => botPages.moveTo(key, conversation),
            gone: () => botPages.gone(key),
            leave: () => botPages.leave(key),
          }}
          decision={entry.decision}
          botName={entry.name}
          tablet={split}
          onOpenTerminal={(reference, title) => onOpenBotTerminal(reference, title)}
          onDeleted={onPopDetail}
        />
      </>
    );
  }
  if (entry.kind === "changes") {
    const header = detailPageHeader(entry);
    return (
      <>
        {split && (
          <PageHeaderDeclaration
            header={{
              ...header,
              left: [columnBack(onPopDetail)],
            }}
          />
        )}
        <TerminalChangesScreen
          entry={entry}
          active={foregroundActive && isTop}
          onFile={terminalDetails.openDiff}
        />
      </>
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
      fromInbox={entry.fromInbox}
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
      onSpaces={onGoToSpaces}
      onOpenChanges={terminalDetails.openChanges}
      onSelectPane={terminalDetails.selectPane}
      now={now}
    />
  );
}
