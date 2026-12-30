import { isBotFirstMessageState, localTaskHome } from "@sigo/bots/contract";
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
import { BotPageGate } from "./bot-chat-gate.tsx";
import { BotChatDialogs, BotChatHome } from "./bot-chat-overlays.tsx";
import { BotChatTimeline } from "./bot-chat-timeline.tsx";
import type { BotBlock, BotChatWebhookUrl } from "./bot-chat-top.tsx";
import { useBotDraft } from "./bot-draft-storage.ts";
import { BotFirstPage } from "./bot-first-message.tsx";
import { BotHomeSkeleton } from "./bot-home-card.tsx";
import { botHomeTab, type BotHomeRequest } from "./bot-home-view.ts";
import { useBotLend } from "./bot-lend-cards.tsx";
import { BotReplyAnnouncement } from "./bot-live-reply.tsx";
import { BotMessageImagesArea } from "./bot-message-images.tsx";
import { BotPageLayout, BotPageTitle } from "./bot-page-layout.tsx";
import type { BotPanelHost } from "./bot-panel-host.ts";
import { botPlace } from "./bot-place.ts";
import type { BotTimelineHandle } from "./bot-timeline.tsx";
import { BotWorkCards } from "./bot-work-cards.tsx";
import { useBotComputer, useBotConversation, useBotLocalTasks } from "./bots-api.ts";
import { useBotChatHandlers } from "./use-bot-chat-handlers.ts";
import { useBotHome } from "./use-bot-home.ts";
import { useBotPageConversation } from "./use-bot-page-conversation.ts";
import { useDiscoveryRefreshOnFocus } from "./use-discovery-refresh.ts";
import { useLivePreview } from "./use-live-preview.ts";

/**
 * A Bot's page (DeskBotChat board, decisions 0050, 0055, 0203, 0225): its Main or Routine conversation, and `Tasks`
 * or `Settings` beside or over it. It is the same page in the browser and in a Desktop tab.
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
}

function OneBotPage({ environmentId, botId, panelHost, request, decision }: BotPageProps) {
  const navigate = useNavigate();
  const openTerminal = useOpenWorkbenchTerminal();
  const workbench = useEnvironmentContext();
  const desktopHost = useDesktopHost();
  const cloudUsage = useCloudUsage();
  const [replaceCredentialId, setReplaceCredentialId] = useState<string | null>(null);
  const [migrationDirection, setMigrationDirection] = useState<"to_cloud" | "to_local" | null>(
    null,
  );
  const [changesTo, setChangesTo] = useState<LocalTaskCard>();
  const [taskId, setTaskId] = useState<string>();
  const [composerDraft, setComposerDraft] = useBotDraft(environmentId, botId);
  const [claimedWebhookUrl, setClaimedWebhookUrl] = useState<BotChatWebhookUrl | null>(null);
  const timelineRef = useRef<BotTimelineHandle>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const now = useNow();

  const { cloudEnv, avoidWake, name } = useBotComputer(environmentId);
  const controller = useBotConversation(environmentId, botId, avoidWake);
  const computerName = controller.offlineComputerName || name || "This computer";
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
    offlineQueuedCount,
    hasEarlierMessages,
    loadingEarlier,
    loadEarlierMessages,
    stopTurn,
    updateBot,
    saveDocument,
    deleteBot,
    answerDecision,
    replyDecision,
    updatePolicy,
    openPreview,
  } = controller;

  const canReadLive = readOnlySource === "live";
  // Model readiness stays current on its own: app focus refreshes host runtime discovery (ADR-0057).
  useDiscoveryRefreshOnFocus(environmentId, canReadLive);
  const { skills } = useBotSkills(environmentId, botId, canReadLive);
  const thread = useBotPageConversation(environmentId, botId, decision, controller);
  const { routine, setRoutine, conversations } = thread;
  const { bot, items, documents, decisionCards, activeTurn } = view;
  const lend = useBotLend(localTasks, { id: botId, name: bot?.name ?? "The Bot" });
  const pageFailure = failure ?? thread.linkFailure;
  const botFailed = !isLoading && (Boolean(pageFailure) || !bot);
  const home = useBotHome(bot !== undefined, request);
  const cardsById = new Map(decisionCards.map((card) => [card.id, card]));
  const linked = decisionTarget(thread.decision, cardsById, localTasks, !canReadLive);
  const livePreview = useLivePreview({ environmentId, botId, workbench, desktopHost, openPreview });

  const isPaused = bot?.status === "paused";

  const {
    handleStop,
    handleSend,
    handleReplyCard,
    handleAnswerCard,
    handleUpdateAutonomy,
    handleShowTask,
    handleSaveDocument,
    handleTogglePause,
    handleDelete,
  } = useBotChatHandlers({
    environmentId,
    bot,
    isPaused,
    activeTurn,
    conversation: controller,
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
    onOpenTab: (tab: "tasks" | "settings") => home.show({ page: tab }),
    panelHost,
  };
  if (botFailed || isLoading || !bot || thread.resolving) {
    return (
      <BotPageGate
        page={page}
        failed={botFailed}
        failure={pageFailure}
        onRetry={thread.linkFailure && !failure ? thread.retryLink : retry}
      />
    );
  }

  const isQuotaExhausted =
    bot.status === "quota_exhausted" ||
    Boolean((bot.runtime === "cloud" || cloudEnv) && cloudUsage.data?.exhausted);
  const isLocalOffline =
    !isQuotaExhausted && bot.runtime === "local" && readOnlySource === "snapshot";
  const place = botPlace({
    bot,
    computerName,
    usage: cloudUsage.data,
    quotaExhausted: isQuotaExhausted,
    offline: isLocalOffline,
  });
  const resetTimeLabel = cloudUsage.data
    ? formatQuotaResetTime(cloudUsage.data.resetsAt)
    : undefined;

  let block: BotBlock | undefined;
  if (isQuotaExhausted) block = "quota";
  else if (isLocalOffline) block = "offline";
  else if (isPaused) block = "paused";

  const taskHome = localTaskHome(localTasks.tasks ?? [], {
    agent: bot.agentDriver,
    now,
    offline: isLocalOffline ? computerName : undefined,
  });
  const nobodyWroteYet =
    !conversations.some(({ hit }) => hit.state.kind === "reported") &&
    !localTasks.failed &&
    !localTasks.tasks?.length &&
    isBotFirstMessageState({
      responsibility: bot.responsibility,
      items,
      activeTurn,
      hasEarlierMessages,
    });
  const asks = waitingAsks(thread.mainCards, localTasks.cards, {
    answering: activeTurn !== null,
    taskId,
    linked: linked?.key,
  });
  const answerProblem =
    answerDecision.variables?.cardId === asks[0]?.key && answerDecision.data?.ok === false
      ? answerDecision.data.detail
      : answerDecision.isError
        ? "Not sent. Try again."
        : undefined;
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
    handleShowTask(id);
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
            onBack={() => setRoutine(undefined)}
          />
        }
        homeLabel={`${bot.name}: ${botHomeTab(home.view) === "tasks" ? "Tasks" : "Settings"}`}
        home={
          home.mounted ? (
            <BotChatHome
              routineContext={routineContext}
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
              onShowTask={handleShowTask}
              onSaveDocument={handleSaveDocument}
              onTogglePause={handleTogglePause}
              onUpdateAutonomy={handleUpdateAutonomy}
              onDelete={handleDelete}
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
            online={canReadLive}
            bot={bot}
            selection={routine}
            skills={skills}
            onAnswer={handleAnswerCard}
            answering={answerDecision.isPending}
            block={block}
            modelReady={!view.modelReadiness || view.modelReadiness.state === "ready"}
            cards={decisionCards}
            computerName={computerName}
            onChangeModel={() => home.show({ page: "model" })}
            onShow={() => home.show({ page: "routines", routineId: routine.hit.routineId })}
          />
        ) : (
          <BotMessageImagesArea
            place={{ target: controller.target, botId, conversationId: bot.ownerConversationId }}
            environmentId={environmentId}
            botName={bot.name}
            computerName={computerName}
            online={canReadLive}
          >
            {(images) => (
              <>
                {linked?.notice && (
                  <p role="status" className="m-0 px-5 py-2 text-body text-fg-muted">
                    {linked.notice}
                  </p>
                )}
                {nobodyWroteYet ? (
                  <BotFirstPage bot={bot} onPick={write} />
                ) : (
                  <BotChatTimeline
                    timelineRef={timelineRef}
                    linked={linked?.key}
                    items={items}
                    routines={{ conversations, now, open: setRoutine }}
                    taskCards={
                      <BotWorkCards
                        botName={bot.name}
                        lend={lend}
                        linked={linked?.key}
                        rows={[...taskHome.now, ...taskHome.notStarted]}
                        tasks={localTasks}
                        onOpenTask={openTask}
                        onRequestChanges={(card) => {
                          setChangesTo(card);
                          composerRef.current?.focus();
                        }}
                        onOpenPreview={livePreview.open}
                        onOpenOutside={openOutside}
                      />
                    }
                    activeTurn={activeTurn}
                    conversation={conversation}
                    bot={bot}
                    cardsById={cardsById}
                    environmentId={environmentId}
                    reach={{ target: controller.target, online: canReadLive, computerName }}
                    hasEarlierMessages={hasEarlierMessages}
                    loadingEarlier={loadingEarlier}
                    onLoadEarlier={loadEarlierMessages}
                    onOpenOutside={openOutside}
                    onChangeModel={() => home.show({ page: "model" })}
                  />
                )}

                <BotReplyAnnouncement conversation={conversation} botName={bot.name} />

                <BotChatComposer
                  inputRef={composerRef}
                  environmentId={environmentId}
                  bot={bot}
                  asks={asks}
                  tasks={localTasks}
                  proposal={lend.proposal}
                  block={block}
                  canReadLive={canReadLive}
                  modelReadiness={isQuotaExhausted ? undefined : view.modelReadiness}
                  resetTimeLabel={resetTimeLabel}
                  computerName={computerName}
                  offlineQueuedCount={offlineQueuedCount}
                  answering={activeTurn !== null}
                  stopping={stopTurn.isPending}
                  updatingBot={updateBot.isPending}
                  answerPending={answerDecision.isPending || replyDecision.isPending}
                  answerProblem={answerProblem}
                  skills={skills}
                  draft={composerDraft}
                  onDraftChange={setComposerDraft}
                  changesTo={changesTo}
                  onChangesTo={setChangesTo}
                  images={images}
                  onSend={handleSend}
                  onStop={handleStop}
                  onAnswerCard={handleAnswerCard}
                  onReplyCard={handleReplyCard}
                  onOpenTerminal={(terminal) => openTerminal({ environmentId, ...terminal })}
                  onTogglePause={handleTogglePause}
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
          </BotMessageImagesArea>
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
