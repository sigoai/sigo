// A Bot's chat on the phone and the iPad (IOSBotChat board, decisions 0050, 0053 and 0225): the conversation, one card at
// the bottom with what waits and the message field, and Tasks, About and Settings behind `⋯`.
import {
  GONE_CONVERSATION_NOTICE,
  isBotFirstMessageState,
  localTaskHome,
  workOfConversation,
} from "@sigo/bots/contract";
import { decisionTarget, waitingAsks, type ReviewChangesRef } from "@sigo/bots/headless";
import { botComputerName } from "@sigo/model-access/headless";
import { useRef, useState } from "react";
import { View, type FlatList, type TextInputInstance } from "react-native";

import { botDrafts } from "../terminal-drafts.ts";
import { softTap, useTapWhenItWaits } from "../ui/foundation/softTap.ts";
import { BubbleSky, useBubbleAir } from "../ui/patterns/chat-thread/BubbleFlight.tsx";
import { AfterAnswer } from "../ui/patterns/chat-thread/ChatNextStep.tsx";
import { saidWords } from "./answer-on-its-way.ts";
import { BotChatComposer } from "./bot-chat-composer.tsx";
import { BotChatHome } from "./bot-chat-home.tsx";
import { BotChatFailure, BotChatLoading } from "./bot-chat-loading.tsx";
import { BotChatNotice, BotChatOverlays } from "./bot-chat-overlays.tsx";
import type { BotChatScreenProps } from "./bot-chat-props.ts";
import { BotChatTimeline, botTimelineItems, type BotTimelineItem } from "./bot-chat-timeline.tsx";
import { botBlock } from "./bot-chat-top.tsx";
import { BotFirstPage, BotNewConversationPage } from "./bot-first-page.tsx";
import { BotLendCards, useBotLend } from "./bot-lend-cards.tsx";
import { BotLocalTaskCards } from "./bot-local-task-cards.tsx";
import { useCodingPlanSignIn } from "./bot-model-section.tsx";
import { useBotRoutinePages, type RoutineView } from "./bot-routine-page.tsx";
import { useConnectorCards } from "./connectors/use-connector-cards.tsx";
import { useBotChatHandlers } from "./use-bot-chat-handlers.ts";
import { useBotConversationPage, useShownTask } from "./use-bot-conversation-page.tsx";
import { useBotConversation } from "./use-bot-conversation.ts";
import { useBotField } from "./use-bot-field.ts";
import { useBotHome } from "./use-bot-home.ts";
import { useBotTimelineScroll } from "./use-bot-timeline-scroll.ts";
import { useDiscoveryRefreshOnForeground } from "./use-discovery-refresh.ts";
import { useFreshStartNotice } from "./use-fresh-start-notice.ts";
import { useGoingMessage } from "./use-going-message.ts";
import { useLivePreview } from "./use-live-preview.ts";
import { useReplyAnnouncements } from "./use-reply-announcements.ts";
import { useWaitingResult } from "./use-waiting-result.ts";

export function BotChatScreen({
  service,
  environmentId,
  environmentName,
  botName,
  conversation,
  conversationGone = false,
  task: shownTask,
  routes,
  decision,
  initialOutside,
  online = true,
  quotaExhausted: quotaExhaustedProp = false,
  resetTimeLabel,
  botId,
  active,
  now,
  onOpenTerminal,
  onOpenBot,
  onDeleted,
  onViewPlans,
  onMoveBackToLocal,
  onMoveToCloud,
  next,
  onHome,
  voiceBackend,
}: BotChatScreenProps) {
  const aside = conversation !== undefined;
  const home = useBotHome();
  const draftOf = { serviceOrigin: service.origin, environmentId, botId };
  /** The Task that the person went to, so what it asks comes first. */
  const [taskId, setTaskId] = useShownTask(shownTask);
  const [changes, setChanges] = useState<ReviewChangesRef>();
  const [outsideId, setOutsideId] = useState(initialOutside);
  const [answered, setAnswered] = useState(false);
  const input = useRef<TextInputInstance>(null);
  const list = useRef<FlatList<BotTimelineItem>>(null);
  const air = useBubbleAir(list);
  const timeline = useBotTimelineScroll(list);

  const target = { service, environmentId, botId };
  const [view, setView] = useState<RoutineView>({});
  const conv = useBotConversation({
    ...target,
    active,
    requested: conversation,
    decision,
    reading: !view.page && (!decision?.startsWith("routine:") || view.taken === decision),
    moveDraft: (from, to) =>
      botDrafts.move({ ...draftOf, conversationId: from }, { ...draftOf, conversationId: to }),
    onOpened: routes.opened,
    avoidWake: !online || quotaExhaustedProp,
    environmentName,
    now,
  });
  const live = online && conv.readOnlySource !== "snapshot";
  const { draft, setDraft, pictures, voice, forget } = useBotField({
    bot: { ...draftOf, conversationId: conversation },
    conversation: conv,
    computerName: environmentName,
    live,
    voiceBackend,
  });
  const messages = useGoingMessage(botId, conv.state.items);
  const handlers = useBotChatHandlers(conv, setDraft, pictures, messages, (id, text) => {
    // From further up the list jumps to its end, and nothing knows yet where the bubble comes to rest.
    if (timeline.atLatest) air.fromField(id, text, input);
  });
  const { problem, setProblem, answerCard, replyCard, send, stop } = handlers;
  const say = (text: string | null) => setProblem(text === null ? null : { text });
  const livePreview = useLivePreview({ conversation: conv, setNotice: say });

  const { liveConversation, localTasks } = conv;
  const state = { ...conv.state, items: messages.items };
  const { activeTurn, bot, decisionCards } = state;
  const tasks: typeof localTasks = {
    ...localTasks,
    answer: (card, answer) => {
      setAnswered(true);
      // An accepted result taps when the computer has it.
      if (answer.kind !== "accept") softTap();
      return localTasks.answer(card, answer);
    },
  };
  const freshNotice = useFreshStartNotice(bot);
  const listed = bot ?? conv.listedBot;
  const name = listed?.name ?? botName;
  const quotaExhausted =
    quotaExhaustedProp || Boolean(conv.quotaExhausted) || bot?.status === "quota_exhausted";
  const offline = listed?.runtime === "local" && !online;
  const block = botBlock({ quotaExhausted, offline, paused: bot?.status === "paused" });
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
    scrolled: timeline.topScrolled,
    onProblem: say,
  });
  const routines = useBotRoutinePages({
    view,
    setView,
    conv,
    draftTarget: draftOf,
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
      responsibility: bot?.responsibility,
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
  // Each Local Task is shown where the owner asked for it.
  const sideId = conv.open?.kind === "side" ? conv.open.id : undefined;
  const here = workOfConversation(aside ? sideId : bot?.ownerConversationId, localTasks, state);
  const goneTo = { taskId, linked: linked?.key };
  const waiting = useWaitingResult(
    here.cards,
    waitingAsks(conv.cards, here.cards, { answering: activeTurn !== null, ...goneTo }),
    goneTo,
  );
  const { asks, result } = waiting;
  const waits = asks.length > 0 || result?.open === true;
  useTapWhenItWaits(waits, active && live && bot !== null && localTasks.tasks !== undefined);
  if (conv.failure) return <BotChatFailure failure={conv.failure} onRetry={conv.retry} />;
  const problemOfAsk = asks[0]?.from === "bot" && problem?.cardId === asks[0].card.id;

  const notice = conversationGone ? GONE_CONVERSATION_NOTICE : linked?.notice;

  function write(words?: string) {
    if (words !== undefined) setDraft((current) => (current.trim() === "" ? words : current));
    input.current?.focus();
  }

  function openTask(id: string) {
    setTaskId(id);
    home.open({ page: "task", taskId: id });
  }

  const showTask = (id: string) =>
    aside && !here.taskIds.has(id) ? routes.showTask(id) : setTaskId(id);

  return (
    <View className="flex-1 flex-row bg-surface-canvas" testID="bot-chat-screen">
      <BubbleSky air={air}>
        {!bot || conv.loadingConversation ? (
          <BotChatLoading waitingFor={environmentName} onRetry={conv.retry} />
        ) : conv.open?.kind === "new" && state.items.length === 0 ? (
          <BotNewConversationPage bot={bot} />
        ) : nobodyWroteYet ? (
          <BotFirstPage bot={bot} onPick={write} />
        ) : (
          <BotChatTimeline
            scroll={{ list, timeline, barInset: page.barInset, onLayout: air.follow }}
            conversation={{ ...conv, state }}
            computerName={environmentName}
            items={botTimelineItems(
              state.items,
              cardsById,
              activeTurn?.turnId,
              aside ? [] : routines.reports,
            )}
            onOpenRoutine={routines.openReport}
            onChangeModel={() => home.open({ page: "model" })}
            onOpenBot={onOpenBot}
            cardsById={cardsById}
            now={now}
            active={active}
            onProblem={say}
            onOpenOutside={setOutsideId}
            onOpenMemory={() => home.open({ page: "memory" })}
            onForget={live ? (receipt) => void handlers.forget(receipt) : undefined}
            onOpenTask={openTask}
            taskCards={
              <>
                {!aside && <BotLendCards lend={lend} onOpenTerminal={onOpenTerminal} />}
                <BotLocalTaskCards
                  botName={bot.name}
                  settled={waiting.settled}
                  rows={[...taskHome.now, ...taskHome.notStarted].filter(
                    ({ id }) => here.taskIds.has(id) && !lent.has(id),
                  )}
                  tasks={tasks}
                  onOpenTask={openTask}
                  onOpenChanges={setChanges}
                  onOpenPreview={(preview) => void livePreview.open(preview)}
                  onOpenOutside={setOutsideId}
                />
              </>
            }
          />
        )}

        <BotChatNotice text={notice} />
        {!page.unknown && (
          <BotChatComposer
            botName={name}
            top={
              bot && {
                bot,
                target: conv.target,
                result,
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
                onAnswer: (card, answer) => {
                  setAnswered(true);
                  softTap();
                  if (timeline.atLatest) air.fromTouch(card.id, saidWords(card, answer));
                  void answerCard(card, answer);
                },
                onOpenTerminal: (terminal, title) =>
                  onOpenTerminal({ environmentId, ...terminal }, title),
                onOpenSettings: () => home.open({ page: "settings" }),
                onOpenModel: () => home.open({ page: "model" }),
                onOpenOutside: setOutsideId,
                onOpenChanges: setChanges,
                onOpenPreview: (preview) => void livePreview.open(preview),
                onRequestChanges: () => write(),
                onShowNewer: waiting.showNewer,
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
            tasks={tasks}
            inputRef={input}
            draft={draft}
            onDraftChange={setDraft}
            pictures={pictures}
            target={conv.target}
            onSend={(words) => {
              setAnswered(false);
              softTap();
              if (!timeline.atLatest) timeline.jumpToLatest();
              void send(words);
            }}
            onReplyCard={(cardId, words) => {
              setAnswered(true);
              softTap();
              void replyCard(cardId, words);
            }}
            sending={conv.sending}
            onStop={activeTurn !== null || conv.stopping ? () => void stop() : undefined}
            stopping={conv.stopping}
            voice={voice}
            connecting={!quotaExhausted && online && !live}
            problem={problemOfAsk ? undefined : problem?.text}
            archived={page.archived}
            freshNotice={aside ? null : freshNotice.notice}
            after={answered && !waits ? <AfterAnswer next={next} onHome={onHome} /> : undefined}
            onJump={
              timeline.atLatest || nobodyWroteYet || conv.open?.kind === "new"
                ? undefined
                : timeline.jumpToLatest
            }
          />
        )}
      </BubbleSky>

      {bot && (
        <BotChatHome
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
          onForget={forget}
          onDeleted={() => onDeleted?.()}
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
        outside={{
          id: outsideId,
          offline: !live,
          computerName: environmentName,
          now,
          onBack: () => setOutsideId(undefined),
        }}
        changes={changes}
        onCloseChanges={() => setChanges(undefined)}
      />
    </View>
  );
}
