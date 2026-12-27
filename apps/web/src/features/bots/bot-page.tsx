import { isBotFirstMessageState, type BotDecisionCardView } from "@sigo/bots/contract";
import { decisionTarget, freshStartOf } from "@sigo/bots/headless";
import { formatQuotaResetTime } from "@sigo/cloud-environments/headless";
import { filterSlashSkills, slashSuggestionsForDraft } from "@sigo/skills/headless";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";

import { BotAvatar } from "../../ui/index.ts";
import { useNow } from "../../ui/lib/clock.tsx";
import { useCloudUsage } from "../cloud/cloud-api.ts";
import { useDesktopHost } from "../desktop-host/use-desktop-host.ts";
import { useEnvironmentContext } from "../environment/environment-context.ts";
import { useOpenTerminalPane as useOpenWorkbenchTerminal } from "../environment/use-open-terminal-pane.ts";
import { useBotRoutines } from "../routines/routines-api.ts";
import { settingsLink } from "../settings/settings-links.ts";
import { useRestoredFallback } from "../shell/restore-location.ts";
import { useBotSkills } from "../skills/skills-api.ts";
import { BotChatComposer } from "./bot-chat-composer.tsx";
import { BotChatFailed, BotChatLoading, botFailureTitle } from "./bot-chat-gate.tsx";
import { BotChatDialogs, BotChatHome } from "./bot-chat-overlays.tsx";
import { BotChatTimeline } from "./bot-chat-timeline.tsx";
import { useBotDraft } from "./bot-draft-storage.ts";
import { BotHomeSkeleton } from "./bot-home-card.tsx";
import type { BotHomeRequest } from "./bot-home-view.ts";
import { BotReplyAnnouncement } from "./bot-live-reply.tsx";
import { BotReadinessStatus } from "./bot-model-fix-card.tsx";
import { BotPageLayout } from "./bot-page-layout.tsx";
import type { BotPanelHost } from "./bot-panel-host.ts";
import { botPlace } from "./bot-place.ts";
import type { BotTimelineHandle } from "./bot-timeline.tsx";
import { BotWorkCards } from "./bot-work-cards.tsx";
import { useBotComputer, useBotConversation, useBotLocalTasks } from "./bots-api.ts";
import { useBotChatHandlers } from "./use-bot-chat-handlers.ts";
import { useBotHome } from "./use-bot-home.ts";
import { useDiscoveryRefreshOnFocus } from "./use-discovery-refresh.ts";
import { useLivePreview } from "./use-live-preview.ts";

export { BotOfflineStrip, BotQuotaLockCard } from "./bot-chat-cards.tsx";

/**
 * A Bot's page (DeskBotChat board, decisions 0050, 0051, 0055, 0203): its one conversation, and Bot
 * home beside or over it. It is the same page in the browser and in a Desktop tab.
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
  const [replyingToCard, setReplyingToCard] = useState<BotDecisionCardView | null>(null);
  const [composerDraft, setComposerDraft] = useBotDraft(environmentId, botId);
  const [claimedWebhookUrl, setClaimedWebhookUrl] = useState<{
    readonly title: string;
    readonly url: string;
    readonly copied: boolean;
  } | null>(null);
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
    offlineQueuedCount,
    hasEarlierMessages,
    loadingEarlier,
    loadEarlierMessages,
    sendMessage,
    stopTurn,
    markRead,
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
  const { claimProposalUrl, invalidate: invalidateRoutines } = useBotRoutines(
    environmentId,
    botId,
    canReadLive,
  );
  const slashSuggestions = slashSuggestionsForDraft(composerDraft, skills);
  const enabledSkills = filterSlashSkills(skills, "");

  const { bot, items, documents, decisionCards, activeTurn } = view;
  const botFailed = !isLoading && (Boolean(failure) || !bot);
  // Where it opens depends on whether there are Tasks, so it waits until they are read or cannot be.
  const taskCount = localTasks.tasks?.length ?? (localTasks.loading ? undefined : 0);
  const home = useBotHome(bot && taskCount, request);
  const openOutside = (id: string) =>
    home.show({ tab: "materials", page: { kind: "outside", id, fromList: false } });
  const openBotSettings = () => home.show({ tab: "settings" });
  const cardsById = new Map(decisionCards.map((card) => [card.id, card]));
  const linked = decisionTarget(decision, items, cardsById, localTasks, !canReadLive);
  const livePreview = useLivePreview({
    environmentId,
    botId,
    workbench,
    desktopHost,
    openPreview,
  });

  // Sync multi-device read boundary automatically while viewing this conversation (skipped on zero-wake snapshot reads).
  const lastMarkedRef = useRef<{ botId: string; seq: number }>({ botId: "", seq: 0 });
  const botUnread = bot?.unread ?? false;
  const latestSeq = bot?.lastMessageSeq ?? 0;
  useEffect(() => {
    if (failure || !bot || !botUnread || readOnlySource === "snapshot" || avoidWake) return;
    if (lastMarkedRef.current.botId === bot.id && latestSeq <= lastMarkedRef.current.seq) return;
    lastMarkedRef.current = { botId: bot.id, seq: latestSeq };
    markRead.mutate(latestSeq);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fire once per unread seq boundary
  }, [bot?.id, botUnread, latestSeq, readOnlySource, avoidWake, failure?.kind]);

  const isPaused = bot?.status === "paused";

  const {
    handleStop,
    handleSend,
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
    routines: { claimProposalUrl, invalidate: invalidateRoutines },
    navigate,
    timelineRef,
    replyingToCard,
    setReplyingToCard,
    setComposerDraft,
    setClaimedWebhookUrl,
  });

  let target: "there" | "gone" | undefined;
  if (!isLoading && failure?.kind === "not_found") target = "gone";
  else if (!isLoading && !failure && bot) target = "there";
  useRestoredFallback(target);

  const page = {
    open: home.open,
    onOpenChange: home.setOpen,
    panelHost,
  };
  if (botFailed) {
    return (
      <BotPageLayout
        {...page}
        label={botFailureTitle(failure ?? undefined)}
        title={null}
        home={undefined}
        homeLabel="Bot home"
      >
        <BotChatFailed failure={failure ?? undefined} onRetry={retry} />
      </BotPageLayout>
    );
  }
  if (isLoading || !bot) {
    return (
      <BotPageLayout
        {...page}
        label="Loading Bot session"
        title={null}
        home={home.open ? <BotHomeSkeleton /> : null}
        homeLabel="Loading Bot home"
      >
        <BotChatLoading />
      </BotPageLayout>
    );
  }

  const isQuotaExhausted =
    bot.status === "quota_exhausted" ||
    Boolean((bot.runtime === "cloud" || cloudEnv) && cloudUsage.data?.exhausted);
  const isLocalOffline =
    !isQuotaExhausted && bot.runtime === "local" && readOnlySource === "snapshot";
  const isCloudHibernated =
    !isQuotaExhausted && cloudEnv !== undefined && cloudEnv.state === "hibernated";
  const isFirstMessage = isBotFirstMessageState({ items, activeTurn, hasEarlierMessages });
  const place = botPlace({
    bot,
    computerName,
    usage: cloudUsage.data,
    quotaExhausted: isQuotaExhausted,
    offline: isLocalOffline,
    hibernated: isCloudHibernated,
  });
  const resetTimeLabel = cloudUsage.data
    ? formatQuotaResetTime(cloudUsage.data.resetsAt)
    : undefined;

  // Model readiness applies once the Bot can run; a used-up cloud keeps the quota lock card instead.
  const modelReadiness = isQuotaExhausted ? undefined : view.modelReadiness;
  const modelNotReady = modelReadiness !== undefined && modelReadiness.state !== "ready";

  return (
    <>
      <BotPageLayout
        {...page}
        label={`${bot.name} session`}
        title={
          <>
            <BotAvatar
              seed={bot.avatar.seed}
              tone={bot.avatar.tone}
              size="xs"
              className="size-4.5"
              muted={isPaused || isQuotaExhausted || isLocalOffline}
            />
            <h1 className="m-0 truncate text-body font-semibold text-fg">{bot.name}</h1>
            <span data-slot="bot-place" className="truncate text-body text-fg-subtle">
              {place}
            </span>
            {modelReadiness && <BotReadinessStatus readiness={modelReadiness} />}
          </>
        }
        homeLabel={`${bot.name} home`}
        home={
          home.mounted ? (
            <BotChatHome
              view={home.view}
              onViewChange={home.setView}
              environmentId={environmentId}
              bot={bot}
              tasks={localTasks}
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
              onWrite={(draft) => {
                if (draft && composerDraft.trim() === "") setComposerDraft(draft);
                composerRef.current?.focus();
              }}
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
        {linked?.notice && (
          <p role="status" className="m-0 px-5 py-2 text-body text-fg-muted">
            {linked.notice}
          </p>
        )}
        <BotChatTimeline
          linkedItem={linked?.itemId}
          linkedTask={linked?.taskKey}
          timelineRef={timelineRef}
          items={items}
          taskCards={
            <BotWorkCards
              bot={bot}
              tasks={localTasks}
              linkedTask={linked?.taskKey}
              onOpenTerminal={(terminal) => openTerminal({ environmentId, ...terminal })}
              onOpenPreview={livePreview.open}
              onOpenOutside={openOutside}
            />
          }
          activeTurn={activeTurn}
          conversation={conversation}
          bot={bot}
          cardsById={cardsById}
          environmentId={environmentId}
          now={now}
          hasEarlierMessages={hasEarlierMessages}
          loadingEarlier={loadingEarlier}
          isFirstMessage={isFirstMessage}
          firstMessageDisabled={
            !canReadLive || isPaused || isQuotaExhausted || modelNotReady || sendMessage.isPending
          }
          answerPending={answerDecision.isPending}
          onLoadEarlier={loadEarlierMessages}
          onSendStarter={handleSend}
          onViewGuardrails={openBotSettings}
          onAnswer={handleAnswerCard}
          onOpenBotSettings={openBotSettings}
          onOpenOutside={openOutside}
          onStartReply={setReplyingToCard}
          onReply={(cardId, text) => replyDecision.mutate({ cardId, text })}
        />

        <BotReplyAnnouncement conversation={conversation} botName={bot.name} />

        <BotChatComposer
          inputRef={composerRef}
          bot={bot}
          environmentId={environmentId}
          canReadLive={canReadLive}
          isQuotaExhausted={isQuotaExhausted}
          isPaused={isPaused}
          isLocalOffline={isLocalOffline}
          isFirstMessage={isFirstMessage}
          modelNotReady={modelNotReady}
          modelReadiness={modelReadiness}
          resetTimeLabel={resetTimeLabel}
          computerName={computerName}
          offlineQueuedCount={offlineQueuedCount}
          activeTurn={activeTurn}
          stopping={stopTurn.isPending}
          updatingBot={updateBot.isPending}
          composerDraft={composerDraft}
          slashSuggestions={slashSuggestions}
          enabledSkills={enabledSkills}
          replyingToCard={replyingToCard && { title: replyingToCard.payload.title }}
          claimedWebhookUrl={claimedWebhookUrl}
          onComposerDraftChange={setComposerDraft}
          onSend={handleSend}
          onStop={handleStop}
          onTogglePause={handleTogglePause}
          onOpenModelSettings={openBotSettings}
          onReplaceKey={(credentialId) => setReplaceCredentialId(credentialId)}
          onViewPlans={() => void navigate(settingsLink("plan"))}
          onMoveToCloud={() => setMigrationDirection("to_cloud")}
          onMoveToLocal={() => setMigrationDirection("to_local")}
          onClearReplyingToCard={() => setReplyingToCard(null)}
          onClaimedWebhookUrlChange={setClaimedWebhookUrl}
        />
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
