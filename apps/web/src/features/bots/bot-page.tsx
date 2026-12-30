import { NEW_BOT_CONVERSATION, isBotFirstMessageState, localTaskHome } from "@sigo/bots/contract";
import { decisionTarget, freshStartOf, waitingAsks, type LocalTaskCard } from "@sigo/bots/headless";
import { formatQuotaResetTime } from "@sigo/cloud-environments/headless";
import { useNavigate } from "@tanstack/react-router";
import { useRef, useState } from "react";

import { useNow } from "../../ui/lib/clock.tsx";
import { useCloudUsage } from "../cloud/cloud-api.ts";
import { useDesktopHost } from "../desktop-host/use-desktop-host.ts";
import { useEnvironmentContext } from "../environment/environment-context.ts";
import { useOpenTerminalPane as useOpenWorkbenchTerminal } from "../environment/use-open-terminal-pane.ts";
import { RoutineConversation } from "../routines/routine-conversation.tsx";
import { settingsLink } from "../settings/settings-links.ts";
import { useRestoredFallback } from "../shell/restore-location.ts";
import { useBotSkills } from "../skills/skills-api.ts";
import { BotChatComposer } from "./bot-chat-composer.tsx";
import { BotChatFailed, BotChatLoading } from "./bot-chat-gate.tsx";
import { BotChatDialogs, BotChatHome } from "./bot-chat-overlays.tsx";
import type { BotChatWebhookUrl } from "./bot-chat-top.tsx";
import { BotConversationsPage } from "./bot-conversations-page.tsx";
import { useBotDraft } from "./bot-draft-storage.ts";
import { BotHomeSkeleton } from "./bot-home-card.tsx";
import {
  BOT_HOME_TITLES,
  botHomeTab,
  type BotHomeRequest,
  type BotHomeTab,
} from "./bot-home-view.ts";
import { useBotLend } from "./bot-lend-cards.tsx";
import { BotReplyAnnouncement } from "./bot-live-reply.tsx";
import { BotPageGate } from "./bot-page-gate.tsx";
import { BotPageLayout, BotPageTitle } from "./bot-page-layout.tsx";
import { BotPageStream } from "./bot-page-stream.tsx";
import type { BotPanelHost } from "./bot-panel-host.ts";
import { botStanding } from "./bot-place.ts";
import type { BotTimelineHandle } from "./bot-timeline.tsx";
import { useBotComputer, useBotConversation, useBotLocalTasks } from "./bots-api.ts";
import { useBotChatHandlers } from "./use-bot-chat-handlers.ts";
import { useBotHome } from "./use-bot-home.ts";
import {
  useBotPageConversation,
  type BotConversationAddress,
} from "./use-bot-page-conversation.ts";
import { useDiscoveryRefreshOnFocus } from "./use-discovery-refresh.ts";
import { useLivePreview } from "./use-live-preview.ts";

/**
 * A Bot's page (DeskBotChat board, decisions 0050, 0055, 0203, 0225, 0238): its Main conversation, or a Side or
 * Routine conversation in its place, and `Conversations`, `Tasks` or `Settings` beside or over it. It is the same page
 * in the browser and in a Desktop tab.
 */
export function BotPage(props: BotPageProps) {
  // Another Bot is another page: nothing typed or chosen for one may reach the other.
  return <OneBotPage key={`${props.environmentId}:${props.botId}`} {...props} />;
}

interface BotPageProps {
  readonly environmentId: string;
  readonly botId: string;
  /** The shell that shows the command for Bot home itself, such as the Desktop View menu. */
  readonly panelHost?: BotPanelHost | undefined;
  readonly request?: BotHomeRequest | undefined;
  /** What a link, such as the one in a chat app, asks the person to decide. */
  readonly decision?: string | undefined;
  /** Where the shell keeps which conversation is open. Without it the page keeps that itself. */
  readonly address?: BotConversationAddress | undefined;
}

function OneBotPage({ environmentId, botId, panelHost, request, decision, address }: BotPageProps) {
  const navigate = useNavigate();
  const openTerminal = useOpenWorkbenchTerminal();
  const workbench = useEnvironmentContext();
  const desktopHost = useDesktopHost();
  const cloudUsage = useCloudUsage();
  const [replaceCredentialId, setReplaceCredentialId] = useState<string | null>(null);
  const [migrationDirection, setMigrationDirection] = useState<"to_cloud" | "to_local" | null>(
    null,
  );
  /** The result whose changes the next words say. */
  const [changesTo, setChangesTo] = useState<LocalTaskCard>();
  /** The Task that the person went to; what it asks comes first. */
  const [taskId, setTaskId] = useState<string>();
  const [ownConversation, setOwnConversation] = useState<string>();
  const [claimedWebhookUrl, setClaimedWebhookUrl] = useState<BotChatWebhookUrl | null>(null);
  const timelineRef = useRef<BotTimelineHandle>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const now = useNow();

  const { cloudEnv, avoidWake } = useBotComputer(environmentId);
  const controller = useBotConversation(environmentId, botId, avoidWake);
  const computerName = controller.offlineComputerName || cloudEnv?.name || "This computer";
  const localTasks = useBotLocalTasks(environmentId, botId, {
    ...controller.tasksReach,
    computerName,
    isCloud: cloudEnv !== undefined,
  });
  const {
    view,
    conversation,
    isLoading,
    failure,
    retry,
    readOnlySource,
    hasEarlierMessages,
    loadingEarlier,
    loadEarlierMessages,
    updateBot,
    saveDocument,
    deleteBot,
    answerDecision,
    replyDecision,
    updatePolicy,
  } = controller;

  const canReadLive = readOnlySource === "live";
  // Model readiness stays current on its own: app focus refreshes host runtime discovery (ADR-0057).
  useDiscoveryRefreshOnFocus(environmentId, canReadLive);
  const { skills } = useBotSkills(environmentId, botId, canReadLive);
  const thread = useBotPageConversation(
    environmentId,
    botId,
    decision,
    controller,
    address ?? { id: ownConversation, go: setOwnConversation },
    localTasks.cards,
  );
  const { routine, setRoutine, conversations, open, owner } = thread;
  const { bot, documents, decisionCards } = view;
  // A Side conversation, or a new one, stands in the place of the Main conversation.
  const aside = open !== undefined && open.kind !== "main";
  const { items, activeTurn } = aside ? (owner.content ?? { items: [], activeTurn: null }) : view;
  const [composerDraft, setComposerDraft] = useBotDraft(environmentId, botId, thread.draftOf);
  const lend = useBotLend(localTasks, { id: botId, name: bot?.name ?? "The Bot" });
  const pageFailure = failure ?? thread.linkFailure;
  const botFailed = !isLoading && (Boolean(pageFailure) || !bot);
  const home = useBotHome(bot !== undefined, request, aside);
  const cardsById = new Map(decisionCards.map((card) => [card.id, card]));
  const linked = decisionTarget(thread.decision, cardsById, localTasks, !canReadLive);
  const livePreview = useLivePreview({
    environmentId,
    botId,
    workbench,
    desktopHost,
    openPreview: controller.openPreview,
  });

  const isPaused = bot?.status === "paused";

  const handlers = useBotChatHandlers({
    environmentId,
    bot,
    isPaused,
    activeTurn,
    conversation: controller,
    owner,
    routines: thread,
    navigate,
    timelineRef,
    composerRef,
    setComposerDraft,
    setClaimedWebhookUrl,
  });

  let target: "there" | "gone" | undefined;
  if (!isLoading && failure?.kind === "not_found") target = "gone";
  else if (!isLoading && !failure && bot) target = "there";
  useRestoredFallback(target);

  const page = {
    open: home.open,
    tab: botHomeTab(home.view),
    onOpenChange: home.setOpen,
    onOpenTab: (tab: BotHomeTab) => home.show({ page: tab }),
    notRead: thread.list.notRead,
    panelHost,
  };
  if (botFailed || isLoading || !bot || !open || thread.resolving) {
    return (
      <BotPageGate
        page={page}
        failure={botFailed ? { of: pageFailure } : undefined}
        homeOpen={home.open}
        onRetry={thread.linkFailure && !failure ? thread.retryLink : retry}
      />
    );
  }

  const { isQuotaExhausted, isLocalOffline, place, block } = botStanding({
    bot,
    computerName,
    usage: cloudUsage.data,
    cloud: cloudEnv !== undefined,
    away: readOnlySource === "snapshot",
  });
  const resetTimeLabel = cloudUsage.data
    ? formatQuotaResetTime(cloudUsage.data.resetsAt)
    : undefined;

  const taskHome = localTaskHome(localTasks.tasks ?? [], {
    agent: bot.agentDriver,
    now,
    offline: isLocalOffline ? computerName : undefined,
  });
  const nobodyWroteYet =
    !conversations.some(({ hit }) => hit.state.kind === "reported") &&
    !localTasks.failed &&
    !localTasks.tasks?.length &&
    isBotFirstMessageState({ items, activeTurn, hasEarlierMessages });
  const asks = waitingAsks(
    aside ? thread.sideCards : thread.mainCards,
    aside ? [] : localTasks.cards,
    { answering: activeTurn !== null, taskId, linked: linked?.key },
  );
  const routineContext = {
    cards: decisionCards,
    openId: routine?.hit.conversationId,
    onConversation: setRoutine,
  };
  const openOutside = (id: string) => home.show({ page: "outside", id });
  const write = (draft?: string) => {
    setRoutine(undefined);
    if (draft && composerDraft.trim() === "") setComposerDraft(draft);
    composerRef.current?.focus();
  };
  const openTask = (id: string) => {
    setTaskId(id);
    home.show({ page: "task", taskId: id });
    handlers.handleShowTask(id);
  };

  return (
    <>
      <BotPageLayout
        {...page}
        label={`${bot.name} session`}
        title={
          <BotPageTitle
            bot={bot}
            place={place}
            muted={isPaused || isQuotaExhausted || isLocalOffline}
            routine={routine?.name}
            side={
              open.kind === "new"
                ? "New conversation"
                : open.kind === "side"
                  ? (open.summary?.title ?? "New conversation")
                  : undefined
            }
            onBack={() => (routine ? setRoutine(undefined) : thread.show(undefined))}
          />
        }
        homeLabel={`${bot.name}: ${BOT_HOME_TITLES[botHomeTab(home.view)]}`}
        home={
          home.mounted ? (
            <BotChatHome
              routineContext={routineContext}
              conversations={
                <BotConversationsPage
                  botName={bot.name}
                  view={thread.list}
                  composing={!routine && open.kind === "new"}
                  onOpen={({ id }) => thread.show(id)}
                  onNew={() => thread.show(NEW_BOT_CONVERSATION)}
                />
              }
              view={home.view}
              onViewChange={home.setView}
              environmentId={environmentId}
              bot={bot}
              tasks={localTasks}
              taskHome={taskHome}
              computerName={computerName}
              livePreview={livePreview}
              documents={documents}
              outsideConversations={view.outsideConversations}
              conversation={conversation}
              savedOutside={
                controller.read?.source === "snapshot"
                  ? controller.read.snapshot.outsideConversations
                  : undefined
              }
              modelReadiness={view.modelReadiness}
              cloudUsage={cloudUsage.data}
              canReadLive={canReadLive}
              offlineComputer={isLocalOffline ? computerName : undefined}
              onTryAgain={retry}
              savingDocument={saveDocument.isPending}
              updatingBot={updateBot.isPending}
              updatingPolicy={updatePolicy.isPending}
              deletingBot={deleteBot.isPending}
              onWrite={write}
              onOpenTerminal={(terminal) => openTerminal({ environmentId, ...terminal })}
              onOpenTask={openTask}
              onShowTask={handlers.handleShowTask}
              onSaveDocument={handlers.handleSaveDocument}
              onTogglePause={handlers.handleTogglePause}
              onUpdateAutonomy={handlers.handleUpdateAutonomy}
              onDelete={handlers.handleDelete}
              onOpenMigration={(direction) => setMigrationDirection(direction)}
              freshStart={freshStartOf(controller.startFresh, view, canReadLive)}
            />
          ) : (
            home.open && <BotHomeSkeleton />
          )
        }
      >
        {routine ? (
          <RoutineConversation
            key={routine.hit.conversationId}
            target={localTasks.target}
            conversation={conversation}
            online={canReadLive}
            bot={bot}
            selection={routine}
            skills={skills}
            onAnswer={handlers.handleAnswerCard}
            answering={answerDecision.isPending}
            block={block}
            modelReady={!view.modelReadiness || view.modelReadiness.state === "ready"}
            cards={decisionCards}
            onShow={() => home.show({ page: "routines", routineId: routine.hit.routineId })}
          />
        ) : open.kind === "unknown" || open.kind === "gone" || (aside && owner.loading) ? (
          <BotChatLoading />
        ) : aside && owner.failed ? (
          <BotChatFailed
            failure={{ title: "Could not read this conversation", retryable: true }}
            onRetry={owner.retry}
          />
        ) : (
          <>
            <BotPageStream
              notice={aside ? undefined : (thread.goneNotice ?? linked?.notice)}
              shows={
                open.kind === "new" ? "new" : aside ? "side" : nobodyWroteYet ? "first" : "main"
              }
              timelineRef={timelineRef}
              linked={linked?.key}
              items={items}
              activeTurn={activeTurn}
              waits={thread.waits}
              conversation={conversation}
              bot={bot}
              cardsById={cardsById}
              environmentId={environmentId}
              earlier={{
                has: hasEarlierMessages,
                loading: loadingEarlier,
                load: loadEarlierMessages,
              }}
              routines={{ conversations, now, open: setRoutine }}
              work={{ lend, rows: [...taskHome.now, ...taskHome.notStarted], tasks: localTasks }}
              onOpenTask={openTask}
              onRequestChanges={(card) => {
                setChangesTo(card);
                composerRef.current?.focus();
              }}
              onOpenPreview={livePreview.open}
              onOpenOutside={openOutside}
              onPick={write}
            />

            <BotReplyAnnouncement
              conversation={conversation}
              conversationId={open.kind === "side" ? open.id : undefined}
              botName={bot.name}
            />

            <BotChatComposer
              inputRef={composerRef}
              environmentId={environmentId}
              bot={bot}
              asks={asks}
              tasks={localTasks}
              proposal={aside ? undefined : lend.proposal}
              block={block}
              canReadLive={canReadLive}
              modelReadiness={isQuotaExhausted ? undefined : view.modelReadiness}
              resetTimeLabel={resetTimeLabel}
              computerName={computerName}
              offlineQueuedCount={controller.offlineQueuedCount}
              answering={activeTurn !== null}
              stopping={owner.stop.isPending}
              updatingBot={updateBot.isPending}
              answerPending={
                answerDecision.isPending ||
                replyDecision.isPending ||
                // The first message opens the conversation, and a second one waits for it.
                (open.kind === "new" && owner.send.isPending)
              }
              answerProblem={answerDecision.isError ? "Not sent. Try again." : undefined}
              skills={skills}
              draft={composerDraft}
              onDraftChange={setComposerDraft}
              changesTo={changesTo}
              onChangesTo={setChangesTo}
              onSend={handlers.handleSend}
              onStop={handlers.handleStop}
              onAnswerCard={handlers.handleAnswerCard}
              onReplyCard={handlers.handleReplyCard}
              onOpenTerminal={(terminal) => openTerminal({ environmentId, ...terminal })}
              onTogglePause={handlers.handleTogglePause}
              onOpenSettings={() => home.show({ page: "settings" })}
              onOpenModelSettings={() => home.show({ page: "model" })}
              onOpenOutside={openOutside}
              onReplaceKey={setReplaceCredentialId}
              onViewPlans={() => void navigate(settingsLink("plan"))}
              onMoveToCloud={() => setMigrationDirection("to_cloud")}
              onMoveToLocal={() => setMigrationDirection("to_local")}
              claimedWebhookUrl={claimedWebhookUrl}
              onClaimedWebhookUrlChange={setClaimedWebhookUrl}
            />
          </>
        )}
      </BotPageLayout>

      <BotChatDialogs
        bot={bot}
        environmentId={environmentId}
        canReadLive={canReadLive}
        replaceCredentialId={replaceCredentialId}
        migrationDirection={migrationDirection}
        onReplaceCredentialClose={() => setReplaceCredentialId(null)}
        onMigrationOpenChange={(open) => {
          if (!open) setMigrationDirection(null);
        }}
      />
    </>
  );
}
