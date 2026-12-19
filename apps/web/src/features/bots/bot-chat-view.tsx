import { isBotFirstMessageState, type BotDecisionCardView } from "@sigo/bots/contract";
import { formatQuotaResetTime } from "@sigo/cloud-environments/headless";
import { filterSlashSkills, slashSuggestionsForDraft } from "@sigo/skills/headless";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { BotAvatar } from "../../ui/index.ts";
import { useNow } from "../../ui/lib/clock.tsx";
import { useCloudUsage } from "../cloud/cloud-api.ts";
import { useDesktopHost } from "../desktop-host/use-desktop-host.ts";
import { useEnvironmentContext } from "../environment/environment-context.ts";
import { useOpenTerminalPane as useOpenWorkbenchTerminal } from "../environment/use-open-terminal-pane.ts";
import { useBotRoutines } from "../routines/routines-api.ts";
import { settingsLink } from "../settings/settings-links.ts";
import { useReportBotRightRailBlocked } from "../shell/right-rail-context.ts";
import { useBotSkills } from "../skills/skills-api.ts";
import { BOT_SESSION_CARD } from "./bot-chat-cards.tsx";
import { BotChatComposer } from "./bot-chat-composer.tsx";
import { BotChatGate } from "./bot-chat-gate.tsx";
import { BotChatDialogs, BotChatHome } from "./bot-chat-overlays.tsx";
import { BotChatTimeline } from "./bot-chat-timeline.tsx";
import { BotHomeRightRailPortal, useBotHomeRightRailState } from "./bot-home-right-rail-portal.tsx";
import { BotReplyAnnouncement } from "./bot-live-reply.tsx";
import { BotReadinessStatus } from "./bot-model-fix-card.tsx";
import type { BotTimelineHandle } from "./bot-timeline.tsx";
import { useBotAvoidWake, useBotConversation } from "./bots-api.ts";
import { useBotChatHandlers } from "./use-bot-chat-handlers.ts";
import { useBotProofViewers } from "./use-bot-proof-viewers.ts";
import { useDiscoveryRefreshOnFocus } from "./use-discovery-refresh.ts";

export { BotOfflineStrip, BotQuotaLockCard } from "./bot-chat-cards.tsx";

// Composer drafts of Bots whose view is off screen, by Bot.
// shortcut: memory only, so a reload starts empty; move to sessionStorage if drafts must survive one.
const keptDrafts = new Map<string, string>();

/**
 * Single continuous Bot conversation view (DeskBotChat board, Decisions 0050, 0051, 0054, 0055, 0133).
 * Top surface-ground Bot capsule toggles the DeskShell flat right-rail Bot home panel.
 */
export function BotChatView({
  environmentId,
  botId,
  leading,
}: {
  environmentId: string;
  botId: string;
  /** Leading expand-sidebar button shown when the sidebar is collapsed. */
  leading: ReactNode;
}) {
  const navigate = useNavigate();
  const openTerminal = useOpenWorkbenchTerminal();
  const workbench = useEnvironmentContext();
  const desktopHost = useDesktopHost();
  const cloudUsage = useCloudUsage();
  const {
    open: homeOpen,
    insideDeskShell,
    settingsOpen: homeSettingsOpen,
    setSettingsOpen: setHomeSettingsOpen,
    shouldMountPanel: shouldMountBotHome,
    toggleHome: handleToggleHome,
    openSettings: openBotSettings,
  } = useBotHomeRightRailState(botId);
  const [replaceCredentialId, setReplaceCredentialId] = useState<string | null>(null);
  const [migrationDirection, setMigrationDirection] = useState<"to_cloud" | "to_local" | null>(
    null,
  );
  const [replyingToCard, setReplyingToCard] = useState<BotDecisionCardView | null>(null);
  const draftKey = JSON.stringify([environmentId, botId]);
  const [composerDraft, setComposerDraft] = useState(() => keptDrafts.get(draftKey) ?? "");
  // Every change is kept at once, so leaving for a terminal tab and coming back finds the draft where it was.
  useEffect(() => {
    if (composerDraft) keptDrafts.set(draftKey, composerDraft);
    else keptDrafts.delete(draftKey);
  }, [draftKey, composerDraft]);
  const [claimedWebhookUrl, setClaimedWebhookUrl] = useState<{
    readonly title: string;
    readonly url: string;
    readonly copied: boolean;
  } | null>(null);
  const timelineRef = useRef<BotTimelineHandle>(null);
  const now = useNow();

  const cloudEnv = cloudUsage.data?.environments.find((env) => env.environmentId === environmentId);
  const waitingForUsage = !workbench.local && cloudUsage.signedIn && cloudUsage.isPending;
  const avoidWake = useBotAvoidWake(
    environmentId,
    cloudEnv !== undefined && (cloudEnv.state !== "running" || Boolean(cloudUsage.data?.exhausted)),
    !waitingForUsage,
  );

  const controller = useBotConversation(environmentId, botId, {
    avoidWake,
    active: !waitingForUsage,
  });
  const {
    view,
    conversation,
    isLoading,
    failure,
    retry,
    readOnlySource,
    offlineComputerName,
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
    correctDelegated,
    updatePolicy,
    openPreview,
    fetchProofDiff,
  } = controller;

  const canReadLive = !waitingForUsage && readOnlySource === "live";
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

  const { bot, items, documents, tasks, decisionCards, proofs, activeTurn } = view;
  const botFailed = !isLoading && (Boolean(failure) || !bot);
  useReportBotRightRailBlocked(environmentId, botId, botFailed);
  const cardsById = new Map(decisionCards.map((card) => [card.id, card]));
  const {
    diffViewer,
    setDiffViewer,
    mediaViewer,
    setMediaViewer,
    previewBusyProofId,
    proofsById,
    handleOpenDiff,
    handleOpenLivePreview,
  } = useBotProofViewers({
    environmentId,
    workbench,
    desktopHost,
    conversation: { fetchProofDiff, openPreview },
    proofs,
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
    handleOpenTerminal,
    handleStop,
    handleSend,
    handleAnswerCard,
    handleCorrectDelegated,
    handleUpdateAutonomy,
    handleSelectTask,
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
    openTerminal: (terminal) => {
      openTerminal({
        environmentId: terminal.environmentId,
        coreId: terminal.coreId,
        terminalId: terminal.address,
      });
    },
  });

  if (isLoading || failure || !bot) {
    return (
      <>
        <BotChatGate
          environmentId={environmentId}
          loading={isLoading}
          failure={failure ?? undefined}
          onRetry={retry}
        />
        {isLoading && (
          <BotHomeRightRailPortal
            open={homeOpen}
            insideDeskShell={insideDeskShell}
            loading={true}
          />
        )}
      </>
    );
  }

  const isQuotaExhausted =
    bot.status === "quota_exhausted" ||
    Boolean((bot.runtime === "cloud" || cloudEnv) && cloudUsage.data?.exhausted);
  const isLocalOffline =
    !isQuotaExhausted && bot.runtime === "local" && readOnlySource === "snapshot";
  const isCloudHibernated =
    !isQuotaExhausted && cloudEnv !== undefined && cloudEnv.state === "hibernated";
  const pillNote = isQuotaExhausted
    ? "Cloud computer · paused"
    : isLocalOffline
      ? "Local · offline"
      : isCloudHibernated
        ? "Cloud computer · hibernated"
        : isPaused
          ? "Paused"
          : bot.runtime === "cloud"
            ? "Cloud computer"
            : "Local";
  const isFirstMessage = isBotFirstMessageState({ items, activeTurn, hasEarlierMessages });
  const computerName = offlineComputerName || cloudEnv?.name || "This computer";
  const resetTimeLabel = cloudUsage.data
    ? formatQuotaResetTime(cloudUsage.data.resetsAt)
    : undefined;

  // Model readiness applies once the Bot can run; a used-up cloud keeps the quota lock card instead.
  const modelReadiness = isQuotaExhausted ? undefined : view.modelReadiness;
  const modelNotReady = modelReadiness !== undefined && modelReadiness.state !== "ready";

  return (
    <div data-slot="bot-chat-shell" className="flex min-h-0 min-w-0 flex-1 bg-surface-ground">
      <main
        aria-label={`${bot.name} session`}
        className="m-0 flex min-h-0 max-w-none min-w-0 flex-1 flex-col px-1.5 pt-0 pb-1.5"
      >
        {/* 44px surface-ground header aligned to y = 22px (macOS traffic lights and pinned corner anchors) */}
        <header data-slot="bot-chat-header" className="bot-chat-header">
          {leading && <div className="absolute left-3 flex items-center gap-1">{leading}</div>}
          <button
            type="button"
            data-slot="bot-header-capsule"
            aria-expanded={homeOpen}
            aria-controls={insideDeskShell ? "bot-home" : undefined}
            onClick={handleToggleHome}
            className="flex h-8 max-w-full cursor-pointer items-center gap-2 rounded-capsule border-0 bg-surface-popover pr-3.5 pl-2 text-body-lg text-fg shadow-rest ring-1 ring-line-hair transition-colors outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus"
          >
            <BotAvatar seed={bot.avatar.seed} tone={bot.avatar.tone} size="sm" muted={isPaused} />
            <span className="truncate font-semibold">{bot.name}</span>
            <span className="truncate text-label font-normal text-fg-subtle">{pillNote}</span>
            {modelReadiness && <BotReadinessStatus readiness={modelReadiness} />}
          </button>
        </header>

        <div data-slot="bot-session-card" className={BOT_SESSION_CARD}>
          <BotChatTimeline
            timelineRef={timelineRef}
            items={items}
            tasks={tasks}
            activeTurn={activeTurn}
            conversation={conversation}
            bot={bot}
            cardsById={cardsById}
            proofsById={proofsById}
            environmentId={environmentId}
            now={now}
            hasEarlierMessages={hasEarlierMessages}
            loadingEarlier={loadingEarlier}
            isFirstMessage={isFirstMessage}
            firstMessageDisabled={
              !canReadLive || isPaused || isQuotaExhausted || modelNotReady || sendMessage.isPending
            }
            answerPending={answerDecision.isPending}
            correctPending={correctDelegated.isPending}
            previewBusyProofId={previewBusyProofId}
            onLoadEarlier={loadEarlierMessages}
            onSendStarter={handleSend}
            onViewGuardrails={openBotSettings}
            onAnswer={handleAnswerCard}
            onOpenModelSettings={openBotSettings}
            onStartReply={setReplyingToCard}
            onReply={(cardId, text) => replyDecision.mutate({ cardId, text })}
            onOpenTerminal={handleOpenTerminal}
            onOpenDiff={handleOpenDiff}
            onOpenPreview={handleOpenLivePreview}
            onOpenMedia={(card, media, mediaId) =>
              setMediaViewer({
                title: card.payload.title,
                media,
                initialMediaId: mediaId,
              })
            }
            onCorrectDelegated={handleCorrectDelegated}
          />

          <BotReplyAnnouncement conversation={conversation} botName={bot.name} />

          <BotChatComposer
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
            replyingToCard={
              replyingToCard
                ? {
                    ...(replyingToCard.taskNumber !== undefined && {
                      taskNumber: replyingToCard.taskNumber,
                    }),
                    title: replyingToCard.payload.title,
                  }
                : null
            }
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
        </div>
      </main>

      <BotChatHome
        open={homeOpen}
        insideDeskShell={insideDeskShell}
        shouldMountPanel={shouldMountBotHome}
        settingsOpen={homeSettingsOpen}
        environmentId={environmentId}
        bot={bot}
        tasks={tasks}
        decisionCards={decisionCards}
        proofs={proofs}
        documents={documents}
        modelReadiness={view.modelReadiness}
        cloudUsage={cloudUsage.data}
        canReadLive={canReadLive}
        offlineInfo={isLocalOffline ? { computerName, queuedCount: offlineQueuedCount } : undefined}
        savingDocument={saveDocument.isPending}
        updatingBot={updateBot.isPending}
        updatingPolicy={updatePolicy.isPending}
        deletingBot={deleteBot.isPending}
        onSettingsOpenChange={setHomeSettingsOpen}
        onSelectTask={handleSelectTask}
        onOpenProofDiff={(proof) => handleOpenDiff(proof.id)}
        onOpenProofMedia={(proof) => setMediaViewer({ title: proof.title, media: proof.media })}
        onOpenProofPreview={(proof) =>
          handleOpenLivePreview(proof.id, proof.preview.state === "asleep")
        }
        onSaveDocument={handleSaveDocument}
        onTogglePause={handleTogglePause}
        onUpdateAutonomy={handleUpdateAutonomy}
        onDelete={handleDelete}
        onOpenMigration={(direction) => setMigrationDirection(direction)}
      />

      <BotChatDialogs
        bot={bot}
        environmentId={environmentId}
        canReadLive={canReadLive}
        replaceCredentialId={replaceCredentialId}
        migrationDirection={migrationDirection}
        diffViewer={diffViewer}
        mediaViewer={mediaViewer}
        onReplaceCredentialClose={() => setReplaceCredentialId(null)}
        onMigrationOpenChange={(open) => {
          if (!open) setMigrationDirection(null);
        }}
        onDiffOpenChange={(open) => {
          if (!open) setDiffViewer(undefined);
        }}
        onDiffRetry={() => {
          if (diffViewer) handleOpenDiff(diffViewer.proofId, diffViewer.initialFilePath);
        }}
        onMediaOpenChange={(open) => {
          if (!open) setMediaViewer(undefined);
        }}
      />
    </div>
  );
}
