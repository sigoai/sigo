// A Bot's chat on the phone and the iPad (IOSBotChat board, decisions 0050, 0053 and 0225): the conversation, one card at
// the bottom with what waits and the message field, and Tasks and Settings behind `⋯`.
import { isBotFirstMessageState, localTaskHome } from "@sigo/bots/contract";
import {
  decisionTarget,
  isTaskAsk,
  waitingAsks,
  type LocalTaskCard,
  type ReviewChangesRef,
} from "@sigo/bots/headless";
import { botComputerName } from "@sigo/model-access/headless";
import type { TerminalReference } from "@sigo/terminals/contract";
import { useRef, useState } from "react";
import { Text, View, type TextInputInstance } from "react-native";

import {
  mergeDictatedDraft,
  useVoiceDictation,
  type VoiceDictationBackend,
} from "../dictation/voice-dictation.ts";
import { usePageScrolled } from "../page-header/use-page-scrolled.ts";
import { botDrafts, useBotDraft } from "../terminal-drafts.ts";
import type { FlashListRef } from "../ui/infra/flash-list/FlashList.ts";
import { BotChatComposer } from "./bot-chat-composer.tsx";
import { BotChatHome } from "./bot-chat-home.tsx";
import { BotChatFailure, BotChatLoading } from "./bot-chat-loading.tsx";
import { BotChatOverlays } from "./bot-chat-overlays.tsx";
import { BotChatTimeline, botTimelineItems, type BotTimelineItem } from "./bot-chat-timeline.tsx";
import type { BotBlock } from "./bot-chat-top.tsx";
import { BotFirstPage, BotNewConversationPage } from "./bot-first-page.tsx";
import { BotLendCards, useBotLend } from "./bot-lend-cards.tsx";
import { BotLocalTaskCards, type LocalTaskCardsHandle } from "./bot-local-task-cards.tsx";
import { useCodingPlanSignIn } from "./bot-model-section.tsx";
import { useBotRoutinePages, type RoutineView } from "./bot-routine-page.tsx";
import { useConnectorCards } from "./connectors/use-connector-cards.tsx";
import { useBotChatHandlers } from "./use-bot-chat-handlers.ts";
import {
  useBotConversationPage,
  type BotConversationRoutes,
} from "./use-bot-conversation-page.tsx";
import { useBotConversation } from "./use-bot-conversation.ts";
import { useBotHome } from "./use-bot-home.ts";
import { useBotTimelineScroll } from "./use-bot-timeline-scroll.ts";
import { useDiscoveryRefreshOnForeground } from "./use-discovery-refresh.ts";
import { useFreshStartNotice } from "./use-fresh-start-notice.ts";
import { useLivePreview } from "./use-live-preview.ts";
import { useReplyAnnouncements } from "./use-reply-announcements.ts";

export interface BotChatScreenProps {
  readonly service: URL;
  readonly environmentId: string;
  readonly environmentName: string;
  /** The name a notification gave, until the Bot itself is read. */
  readonly botName?: string | undefined;
  /** The Side conversation of this page, or `NEW_BOT_CONVERSATION`. None is the Main conversation. */
  readonly conversation?: string | undefined;
  /** Main took the place of a conversation that no longer exists. */
  readonly conversationGone?: boolean | undefined;
  readonly routes: BotConversationRoutes;
  /** What a link, such as the one in a chat app, asks the person to decide. */
  readonly decision?: string | undefined;
  /** The Outside conversation to open first. */
  readonly initialOutside?: string | undefined;
  readonly online?: boolean | undefined;
  readonly quotaExhausted?: boolean | undefined;
  readonly resetTimeLabel?: string | undefined;
  readonly botId: string;
  readonly active: boolean;
  /** iPad split layout: Tasks and Settings open in a column on the right instead of a sheet. */
  readonly tablet?: boolean | undefined;
  readonly now: number;
  readonly onOpenTerminal: (reference: TerminalReference, title?: string) => void;
  readonly onDeleted?: (() => void) | undefined;
  readonly onViewPlans?: (() => void) | undefined;
  readonly onMoveBackToLocal?: (() => void) | undefined;
  readonly onMoveToCloud?: (() => void) | undefined;
  /** Injectable voice dictation backend for deterministic component tests. */
  readonly voiceBackend?: VoiceDictationBackend | undefined;
}

export function BotChatScreen({
  service,
  environmentId,
  environmentName,
  botName,
  conversation,
  conversationGone = false,
  routes,
  decision,
  initialOutside,
  online = true,
  quotaExhausted: quotaExhaustedProp = false,
  resetTimeLabel,
  botId,
  active,
  tablet = false,
  now,
  onOpenTerminal,
  onDeleted,
  onViewPlans,
  onMoveBackToLocal,
  onMoveToCloud,
  voiceBackend,
}: BotChatScreenProps) {
  const aside = conversation !== undefined;
  // The column of an iPad belongs to the Main conversation.
  const column = tablet && !aside;
  const home = useBotHome(column);
  const draftOf = {
    serviceOrigin: service.origin,
    environmentId,
    botId,
    conversationId: conversation,
  };
  const [draft, setDraft] = useBotDraft(draftOf);
  /** The Task that the person went to, so what it asks comes first. */
  const [taskId, setTaskId] = useState<string>();
  const [changesTo, setChangesTo] = useState<LocalTaskCard>();
  const [changes, setChanges] = useState<ReviewChangesRef>();
  const [outsideId, setOutsideId] = useState(initialOutside);
  const input = useRef<TextInputInstance>(null);
  const list = useRef<FlashListRef<BotTimelineItem>>(null);
  const results = useRef<LocalTaskCardsHandle>(null);
  const timeline = useBotTimelineScroll(list);
  const { scrolled, scrollProps } = usePageScrolled();

  const target = { service, environmentId, botId };
  const [view, setView] = useState<RoutineView>({});
  const conv = useBotConversation({
    ...target,
    active,
    requested: conversation,
    decision,
    reading: !view.page && (!decision?.startsWith("routine:") || view.taken === decision),
    onOpened(id) {
      // What was typed since the first message left belongs to the conversation that it opened.
      botDrafts.move(draftOf, { ...draftOf, conversationId: id });
      routes.opened(id);
    },
    avoidWake: !online || quotaExhaustedProp,
    environmentName,
    now,
  });
  const voice = useVoiceDictation({
    backend: voiceBackend,
    // Decision 0053: what was said is written into the field, and never sent by itself.
    onTranscript: (transcript) => setDraft((current) => mergeDictatedDraft(current, transcript)),
  });
  const { problem, setProblem, answerCard, replyCard, send, stop } = useBotChatHandlers(
    conv,
    setDraft,
  );
  const say = (text: string | null) => setProblem(text === null ? null : { text });
  const livePreview = useLivePreview({ conversation: conv, setNotice: say });

  const { liveConversation, localTasks, state } = conv;
  const { activeTurn, bot, decisionCards } = state;
  const freshNotice = useFreshStartNotice(bot);
  const listed = bot ?? conv.listedBot;
  const name = listed?.name ?? botName;
  const live = online && conv.readOnlySource !== "snapshot";
  const quotaExhausted =
    quotaExhaustedProp || Boolean(conv.quotaExhausted) || bot?.status === "quota_exhausted";
  let block: BotBlock | undefined;
  if (quotaExhausted) block = "quota";
  else if (listed?.runtime === "local" && !online) block = "offline";
  else if (bot?.status === "paused") block = "paused";
  const connectorCards = useConnectorCards({
    ...target,
    bot: { id: botId, name: name ?? "The Bot" },
    computerName: environmentName,
    online,
    live,
  });
  const lend = useBotLend({
    service,
    environmentId,
    bot: { id: botId, name: name ?? "The Bot" },
    computer: environmentName,
    live,
    now,
    onNotice: say,
  });
  useReplyAnnouncements(active, liveConversation, conversation);
  // Model readiness stays current on its own: returning to the app refreshes discovery (ADR-0057).
  useDiscoveryRefreshOnForeground(service, environmentId);
  const codingPlanSignIn = useCodingPlanSignIn(
    service,
    environmentId,
    botComputerName(bot?.runtime),
    onOpenTerminal,
  );

  const page = useBotConversationPage({
    conversation,
    conv,
    routes,
    botId,
    name,
    listed,
    place: { environmentName, quotaExhausted, online },
    live,
    home,
    scrolled,
    onProblem: say,
  });
  const routines = useBotRoutinePages({
    view,
    setView,
    conv,
    botId,
    decision,
    home,
    live,
    environmentName,
    now,
    block,
    write,
    answerCard,
    problem,
  });
  if (conv.failure) return <BotChatFailure failure={conv.failure} onRetry={conv.retry} />;

  const cardsById = new Map(decisionCards.map((card) => [card.id, card]));
  const lent = new Set(localTasks.tasks?.flatMap((task) => (task.lent ? [task.id] : [])));
  const taskHome = localTaskHome(localTasks.tasks ?? [], {
    agent: bot?.agentDriver ?? "claude-code",
    now,
    offline: block === "offline" ? environmentName : undefined,
  });
  const nobodyWroteYet =
    !aside &&
    !routines.hasReports &&
    !localTasks.failed &&
    !localTasks.tasks?.length &&
    isBotFirstMessageState({
      items: state.items,
      activeTurn,
      hasEarlierMessages: conv.hasEarlierMessages,
    });
  // What is kept from last time cannot say yet whether the decision still waits.
  const linked = decisionTarget(
    routines.linked || (conv.readOnlySource === "snapshot" && online) ? undefined : decision,
    cardsById,
    localTasks,
    !online,
  );
  // Local Tasks belong to the Bot, and their work is told in its Main conversation.
  const asks = waitingAsks(conv.cards, aside ? [] : localTasks.cards, {
    answering: activeTurn !== null,
    taskId,
    linked: linked?.key,
  });
  const problemOfAsk = asks[0]?.from === "bot" && problem?.cardId === asks[0].card.id;

  const notice = conversationGone
    ? "The conversation in this link no longer exists. This is the Main conversation."
    : linked?.notice;

  function write(words?: string) {
    if (words !== undefined) setDraft((current) => (current.trim() === "" ? words : current));
    input.current?.focus();
  }

  function openTask(id: string) {
    setTaskId(id);
    home.open({ page: "task", taskId: id });
  }

  function showTask(id: string) {
    setTaskId(id);
    if (!localTasks.cards.some((card) => card.task.id === id && isTaskAsk(card)))
      results.current?.showTask(id);
  }

  return (
    <View className="flex-1 flex-row bg-surface-grouped" testID="bot-chat-screen">
      <View className="flex-1">
        {!bot || conv.loadingConversation ? (
          <BotChatLoading waitingFor={environmentName} onRetry={conv.retry} />
        ) : conv.open?.kind === "new" ? (
          <BotNewConversationPage bot={bot} />
        ) : nobodyWroteYet ? (
          <BotFirstPage bot={bot} onPick={write} />
        ) : (
          <BotChatTimeline
            scroll={{ list, timeline, scrollProps }}
            conversation={conv}
            items={botTimelineItems(
              state.items,
              cardsById,
              activeTurn?.turnId,
              aside ? [] : routines.reports,
            )}
            onOpenRoutine={routines.openReport}
            cardsById={cardsById}
            now={now}
            active={active}
            onProblem={say}
            onOpenOutside={setOutsideId}
            taskCards={
              aside ? null : (
                <>
                  <BotLendCards lend={lend} onOpenTerminal={onOpenTerminal} />
                  <BotLocalTaskCards
                    ref={results}
                    botName={bot.name}
                    linked={linked?.key}
                    rows={[...taskHome.now, ...taskHome.notStarted].filter(
                      ({ id }) => !lent.has(id),
                    )}
                    tasks={localTasks}
                    onOpenTask={openTask}
                    onOpenPreview={(preview) => void livePreview.open(preview)}
                    onOpenOutside={setOutsideId}
                    onRequestChanges={(card) => {
                      setChangesTo(card);
                      write();
                    }}
                    onShowCard={(fromEnd) => timeline.scrollToFooter(fromEnd, page.barInset)}
                  />
                </>
              )
            }
          />
        )}

        {notice !== undefined && (
          <Text accessibilityLiveRegion="polite" className="px-5 pb-1.5 text-body text-fg-muted">
            {notice}
          </Text>
        )}
        <BotChatComposer
          botName={name}
          top={
            bot && {
              bot,
              proposal: aside ? undefined : lend.proposal,
              askProblem: problemOfAsk ? problem.text : undefined,
              busy: conv.answeringCardId !== null,
              block,
              live,
              offline: !online,
              environmentName,
              queuedEvents: conv.queuedEvents ?? 0,
              resetTimeLabel,
              // It applies once the Bot can run.
              modelReadiness: quotaExhausted ? undefined : state.modelReadiness,
              signingIn: codingPlanSignIn.pending,
              connectorCards,
              now,
              hasTerminal: localTasks.hasTerminal,
              onAnswer: (card, answer) => void answerCard(card, answer),
              onOpenTerminal: (terminal, title) =>
                onOpenTerminal({ environmentId, ...terminal }, title),
              onOpenSettings: () => home.open({ page: "settings" }),
              onOpenModel: () => home.open({ page: "model" }),
              onOpenOutside: setOutsideId,
              onSignIn: codingPlanSignIn.start,
              onResume: () =>
                void conv
                  .updateBotAction("resume")
                  .catch(() => say("Not resumed. Check your connection and try again.")),
              onViewPlans,
              onMoveBackToLocal,
              onMoveToCloud,
            }
          }
          asks={asks}
          tasks={localTasks}
          inputRef={input}
          draft={draft}
          onDraftChange={setDraft}
          changesTo={changesTo}
          onChangesTo={setChangesTo}
          onSend={(words) => void send(words)}
          onReplyCard={(cardId, words) => void replyCard(cardId, words)}
          sending={conv.sending}
          onStop={activeTurn !== null || conv.stopping ? () => void stop() : undefined}
          stopping={conv.stopping}
          voice={voice}
          connecting={!quotaExhausted && online && !live}
          problem={problemOfAsk ? undefined : problem?.text}
          archived={page.archived}
          freshNotice={aside ? null : freshNotice.notice}
          onJump={
            timeline.atLatest || nobodyWroteYet || conv.open?.kind === "new"
              ? undefined
              : timeline.jumpToLatest
          }
        />
      </View>

      {bot && (
        <BotChatHome
          column={column}
          home={home}
          place={{ service, environmentId, computerName: environmentName, online }}
          conv={conv}
          bot={bot}
          live={live}
          now={now}
          taskHome={taskHome}
          onOpenRoutine={routines.openDetail}
          onOpenOutside={setOutsideId}
          onWrite={write}
          onShowTask={showTask}
          onOpenChanges={setChanges}
          onOpenPreview={(preview) => void livePreview.open(preview)}
          onFreshStarted={freshNotice.show}
          onDeleted={() => {
            setDraft("");
            onDeleted?.();
          }}
          onOpenTerminal={onOpenTerminal}
        />
      )}
      {connectorCards.sheet}
      {page.sheets}
      {routines.page}
      <BotChatOverlays
        place={{ service, environmentId }}
        conv={conv}
        livePreview={livePreview}
        outside={{ id: outsideId, offline: !live, now, onBack: () => setOutsideId(undefined) }}
        changes={changes}
        onCloseChanges={() => setChanges(undefined)}
      />
    </View>
  );
}
