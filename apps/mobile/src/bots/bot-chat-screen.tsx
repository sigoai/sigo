// A Bot's chat on the phone and the iPad (IOSBotChat board, decisions 0050, 0053 and 0225): the conversation, one card at
// the bottom with what waits and the message field, and Tasks and Settings behind `⋯`.
import { isBotFirstMessageState, localTaskHome } from "@sigo/bots/contract";
import {
  decisionTarget,
  isTaskAsk,
  unreadTasks,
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
import { useBotDraft } from "../terminal-drafts.ts";
import type { FlashListRef } from "../ui/infra/flash-list/FlashList.ts";
import { AfterAnswer, type ChatNext } from "../ui/patterns/chat-thread/ChatNextStep.tsx";
import { BotChatComposer } from "./bot-chat-composer.tsx";
import { BotChatFailure, BotChatLoading } from "./bot-chat-loading.tsx";
import { BotChatTimeline, botTimelineItems, type BotTimelineItem } from "./bot-chat-timeline.tsx";
import { botPlace, useBotChatBar } from "./bot-chat-title.tsx";
import type { BotBlock } from "./bot-chat-top.tsx";
import { BotFirstPage } from "./bot-first-page.tsx";
import { BotHome } from "./bot-home.tsx";
import { BotLendCards, useBotLend } from "./bot-lend-cards.tsx";
import { BotLocalTaskCards, type LocalTaskCardsHandle } from "./bot-local-task-cards.tsx";
import { useCodingPlanSignIn } from "./bot-model-section.tsx";
import { BotOutsidePage } from "./bot-outside-conversation.tsx";
import { useConnectorCards } from "./connectors/use-connector-cards.tsx";
import { LivePreviewModal } from "./live-preview-sheet.tsx";
import { LocalTaskChangesPage } from "./local-task-card.tsx";
import { useBotChatHandlers } from "./use-bot-chat-handlers.ts";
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
  readonly now: number;
  readonly onOpenTerminal: (reference: TerminalReference, title?: string) => void;
  readonly onDeleted?: (() => void) | undefined;
  readonly onViewPlans?: (() => void) | undefined;
  readonly onMoveBackToLocal?: (() => void) | undefined;
  readonly onMoveToCloud?: (() => void) | undefined;
  /** What else waits for the person, offered after an answer; without it the way back to Terminals (rule A11). */
  readonly next?: ChatNext | undefined;
  /** Left out where the list stays beside the chat. */
  readonly onHome?: (() => void) | undefined;
  /** Injectable voice dictation backend for deterministic component tests. */
  readonly voiceBackend?: VoiceDictationBackend | undefined;
}

export function BotChatScreen({
  service,
  environmentId,
  environmentName,
  botName,
  decision,
  initialOutside,
  online = true,
  quotaExhausted: quotaExhaustedProp = false,
  resetTimeLabel,
  botId,
  active,
  now,
  onOpenTerminal,
  onDeleted,
  onViewPlans,
  onMoveBackToLocal,
  onMoveToCloud,
  next,
  onHome,
  voiceBackend,
}: BotChatScreenProps) {
  const home = useBotHome();
  const [draft, setDraft] = useBotDraft({ serviceOrigin: service.origin, environmentId, botId });
  /** The Task that the person went to, so what it asks comes first. */
  const [taskId, setTaskId] = useState<string>();
  const [changesTo, setChangesTo] = useState<LocalTaskCard>();
  const [changes, setChanges] = useState<ReviewChangesRef>();
  const [outsideId, setOutsideId] = useState(initialOutside);
  /** Something was answered here, and no message went out after it. */
  const [answered, setAnswered] = useState(false);
  const input = useRef<TextInputInstance>(null);
  const list = useRef<FlashListRef<BotTimelineItem>>(null);
  const results = useRef<LocalTaskCardsHandle>(null);
  const timeline = useBotTimelineScroll(list);
  const { scrolled, scrollProps } = usePageScrolled();

  const target = { service, environmentId, botId };
  const conv = useBotConversation({
    ...target,
    active,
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
  const tasks: typeof localTasks = {
    ...localTasks,
    answer: (...given) => {
      setAnswered(true);
      return localTasks.answer(...given);
    },
  };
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
  useReplyAnnouncements(active, liveConversation);
  // Model readiness stays current on its own: returning to the app refreshes discovery (ADR-0057).
  useDiscoveryRefreshOnForeground(service, environmentId);
  const codingPlanSignIn = useCodingPlanSignIn(
    service,
    environmentId,
    botComputerName(bot?.runtime),
    onOpenTerminal,
  );

  const { barInset } = useBotChatBar({
    name,
    bot: listed,
    place: listed && botPlace({ bot: listed, environmentName, quotaExhausted, online }),
    onMore: bot && (() => home.open({ page: "tasks" })),
    scrolled,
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
    !localTasks.failed &&
    !localTasks.tasks?.length &&
    isBotFirstMessageState({
      items: state.items,
      activeTurn,
      hasEarlierMessages: conv.hasEarlierMessages,
    });
  // What is kept from last time cannot say yet whether the decision still waits.
  const linked = decisionTarget(
    conv.readOnlySource === "snapshot" && online ? undefined : decision,
    cardsById,
    localTasks,
    !online,
  );
  const asks = waitingAsks(decisionCards, localTasks.cards, {
    answering: activeTurn !== null,
    taskId,
    linked: linked?.key,
  });
  const [ask] = asks;
  const problemOfAsk = ask?.from === "bot" && problem?.cardId === ask.card.id;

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
    <View className="flex-1 flex-row bg-surface-canvas" testID="bot-chat-screen">
      <View className="flex-1">
        {!bot ? (
          <BotChatLoading waitingFor={environmentName} onRetry={conv.retry} />
        ) : nobodyWroteYet ? (
          <BotFirstPage bot={bot} onPick={write} />
        ) : (
          <BotChatTimeline
            scroll={{ list, timeline, scrollProps }}
            conversation={conv}
            items={botTimelineItems(state.items, cardsById, activeTurn?.turnId)}
            cardsById={cardsById}
            now={now}
            active={active}
            onProblem={say}
            onOpenOutside={setOutsideId}
            taskCards={
              <>
                <BotLendCards lend={lend} onOpenTerminal={onOpenTerminal} />
                <BotLocalTaskCards
                  ref={results}
                  botName={bot.name}
                  linked={linked?.key}
                  rows={[...taskHome.now, ...taskHome.notStarted].filter(({ id }) => !lent.has(id))}
                  tasks={tasks}
                  onOpenTask={openTask}
                  onOpenPreview={(preview) => void livePreview.open(preview)}
                  onOpenOutside={setOutsideId}
                  onRequestChanges={(card) => {
                    setChangesTo(card);
                    write();
                  }}
                  onShowCard={(fromEnd) => timeline.scrollToFooter(fromEnd, barInset)}
                />
              </>
            }
          />
        )}

        {linked?.notice !== undefined && (
          <Text accessibilityLiveRegion="polite" className="px-5 pb-1.5 text-body text-fg-muted">
            {linked.notice}
          </Text>
        )}
        <BotChatComposer
          botName={name}
          top={
            bot && {
              bot,
              proposal: lend.proposal,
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
                void answerCard(card, answer);
              },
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
          tasks={tasks}
          inputRef={input}
          draft={draft}
          onDraftChange={setDraft}
          changesTo={changesTo}
          onChangesTo={setChangesTo}
          onSend={(words) => {
            setAnswered(false);
            void send(words);
          }}
          onReplyCard={(cardId, words) => {
            setAnswered(true);
            void replyCard(cardId, words);
          }}
          sending={conv.sending}
          onStop={activeTurn !== null || conv.stopping ? () => void stop() : undefined}
          stopping={conv.stopping}
          voice={voice}
          connecting={!quotaExhausted && online && !live}
          problem={problemOfAsk ? undefined : problem?.text}
          freshNotice={freshNotice.notice}
          after={
            answered && asks.length === 0 ? <AfterAnswer next={next} onHome={onHome} /> : undefined
          }
          onJump={timeline.atLatest || nobodyWroteYet ? undefined : timeline.jumpToLatest}
        />
      </View>

      {bot && (
        <BotHome
          home={home}
          place={{ service, environmentId, computerName: environmentName, online }}
          bot={bot}
          now={now}
          documents={state.documents}
          outsideConversations={state.outsideConversations}
          outsideTarget={conv.outsideTarget}
          onOpenOutside={(id) => home.leave(() => setOutsideId(id))}
          onTryAgain={conv.retry}
          modelReadiness={state.modelReadiness}
          tasks={localTasks.tasks}
          taskHome={taskHome}
          unread={unreadTasks(localTasks, !live, environmentName)}
          taskPlace={{
            target: localTasks.target,
            computer: environmentName,
            offline: !live,
            onTell: (words) => home.leave(() => write(words)),
            onShowInChat: (id) => home.leave(() => showTask(id)),
            openTerminal: (terminal, title) =>
              localTasks.hasTerminal(terminal)
                ? () => home.leave(() => onOpenTerminal({ environmentId, ...terminal }, title))
                : undefined,
            onOpenChanges: (ref) => home.leave(() => setChanges(ref)),
            onOpenPreview: (preview) => home.leave(() => void livePreview.open(preview)),
          }}
          freshStart={conv.freshStart}
          onFreshStarted={() => home.leave(freshNotice.show)}
          onWrite={() => home.leave(() => write())}
          onSaveDocument={conv.saveDocument}
          onChangeLevel={(autonomyLevel) => conv.updatePolicy({ autonomyLevel })}
          onChangeGuardrails={(guardrails) => conv.updatePolicy({ guardrails })}
          onTogglePause={() => conv.updateBotAction(bot.status === "paused" ? "resume" : "pause")}
          onDeleteBot={async () => {
            await conv.removeBot();
            setDraft("");
            home.leave(onDeleted);
          }}
          onOpenTerminal={(reference, title) => home.leave(() => onOpenTerminal(reference, title))}
        />
      )}
      <LivePreviewModal
        service={service}
        environmentId={environmentId}
        grant={livePreview.grant}
        onClose={livePreview.close}
      />
      {connectorCards.sheet}
      {bot && outsideId !== undefined && conv.outsideTarget && (
        <BotOutsidePage
          key={outsideId}
          bot={bot}
          target={conv.outsideTarget}
          conversations={state.outsideConversations}
          saved={conv.savedOutside}
          id={outsideId}
          offline={!live}
          now={now}
          onBack={() => setOutsideId(undefined)}
        />
      )}
      {changes && (
        <LocalTaskChangesPage
          target={localTasks.target}
          changes={changes}
          onClose={() => setChanges(undefined)}
        />
      )}
    </View>
  );
}
