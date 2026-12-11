import {
  formatBotRelativeTime,
  isBotFirstMessageState,
  type BotAutonomyLevel,
  type BotConversationItem,
  type BotDecisionAnswer,
  type BotDecisionCardView,
  type BotDocumentKind,
  type BotProofMedia,
  type BotTerminalRef,
  botReplyText,
} from "@sigo/bots/contract";
import { formatQuotaResetTime } from "@sigo/cloud-environments/headless";
import {
  applySlashSkillSelection,
  filterSlashSkills,
  parseSlashSkillInvocation,
  slashSuggestionsForDraft,
} from "@sigo/skills/headless";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  ArrowRightLeft,
  BookMarked,
  Check,
  CheckCircle2,
  ChevronRight,
  Copy,
  Lock,
  MessageSquareReply,
  PanelRight,
  Pause,
  Reply,
  Terminal,
  Wrench,
  X,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import {
  BotAvatar,
  BotDecisionCard,
  Button,
  cn,
  DropdownMenuItem,
  DropdownMenuLabel,
  MessageComposer,
  Skeleton,
  toast,
} from "../../ui/index.ts";
import { useCloudUsage } from "../cloud/cloud-api.ts";
import { ConnectServicesCardBody } from "../connectors/connect-services-card-body.tsx";
import { ConnectedServicesSection } from "../connectors/connected-services-section.tsx";
import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import { useOpenWorkbenchTerminal } from "../inbox/use-inbox-navigation.ts";
import { AutomationCardBody } from "../routines/automation-card-body.tsx";
import { useBotRoutines } from "../routines/routines-api.ts";
import { TriggersAndAutomationsSection } from "../routines/triggers-and-automations-section.tsx";
import { settingsLink } from "../settings/settings-links.ts";
import { useBotSkills } from "../skills/skills-api.ts";
import { SlashSkillMenu } from "../skills/slash-skill-menu.tsx";
import { useNow } from "../workbench/use-now.ts";
import { useWorkbench } from "../workbench/workbench-context.ts";
import { workbenchLink } from "../workbench/workbench-links.ts";
import { BotFirstMessagePrompts } from "./bot-first-message.tsx";
import { BotHomePanel } from "./bot-home-panel.tsx";
import { BotMigrationDialog } from "./bot-migration-dialog.tsx";
import { BotModelFix, BotReadinessStatus } from "./bot-model-fix-card.tsx";
import {
  BotProofDiffDialog,
  BotProofMediaDialog,
  type ProofDiffViewerData,
} from "./bot-proof-viewers.tsx";
import { isModelNotReadyRefusal, useBotAvoidWake, useBotConversation } from "./bots-api.ts";
import { launchAuthenticatedPreview } from "./live-preview-launch.ts";
import { useDiscoveryRefreshOnFocus } from "./use-discovery-refresh.ts";

const BOT_SESSION_CARD =
  "ring-hairline m-2 ml-3 flex min-h-0 min-w-0 max-w-none flex-1 flex-col overflow-hidden rounded-panel bg-surface-card p-0 shadow-rest ring-line-hair";

function DelegatedAnswerEntryRow({
  entry,
  correcting,
  onCorrect,
}: {
  entry: Extract<BotConversationItem, { kind: "activity_summary" }>["entries"][number] & {
    kind: "delegated_answer";
  };
  correcting: boolean;
  onCorrect: (delegatedAnswerId: string, correction: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");

  function submit() {
    const trimmed = draft.trim();
    if (!trimmed) return;
    onCorrect(entry.delegatedAnswerId, trimmed);
    setDraft("");
    setEditing(false);
  }

  return (
    <div
      data-slot="activity-delegated_answer"
      data-delegated-id={entry.delegatedAnswerId}
      className="flex flex-col gap-1.5"
    >
      <div className="flex items-start gap-2">
        <MessageSquareReply
          aria-hidden="true"
          className="mt-0.5 size-3.5 flex-none text-status-attention"
        />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex items-center gap-2">
            <span className="font-mono text-caption text-fg-subtle">#{entry.taskNumber}</span>
            <span className="min-w-0 flex-1 text-fg">
              Answered automatically: <span className="font-medium">{entry.answer}</span>
            </span>
            <button
              type="button"
              data-slot="delegated-correct-button"
              disabled={correcting}
              onClick={() => setEditing((open) => !open)}
              className="flex-none cursor-pointer rounded-capsule border-0 bg-surface-popover px-2.5 py-0.5 text-caption font-medium text-accent ring-1 ring-line-hair transition-colors outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus"
            >
              Correct
            </button>
          </div>
          <span className="text-caption text-fg-subtle">{entry.question}</span>
          {entry.corrected && entry.correctionText && (
            <span
              data-slot="delegated-correction-receipt"
              className="inline-flex items-center gap-1 text-caption text-status-done"
            >
              <CheckCircle2 aria-hidden="true" className="size-3 flex-none" />
              <span>Corrected: {entry.correctionText}</span>
            </span>
          )}
        </div>
      </div>

      {editing && (
        <div data-slot="delegated-correction-form" className="ml-5.5 flex items-center gap-1.5">
          <input
            type="text"
            autoFocus
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                submit();
              } else if (event.key === "Escape") {
                setEditing(false);
                setDraft("");
              }
            }}
            aria-label="Correction override"
            placeholder="Send the right instruction to this task…"
            className="h-7 min-w-0 flex-1 rounded-capsule border-0 bg-surface-popover px-3 text-body-sm text-fg ring-1 ring-line-hair outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
          />
          <Button
            type="button"
            size="small"
            variant="primary"
            disabled={!draft.trim()}
            onClick={submit}
          >
            Send override
          </Button>
        </div>
      )}
    </div>
  );
}

function ActivitySummaryRow({
  item,
  correcting,
  onCorrectDelegated,
  onOpenTerminal,
}: {
  item: Extract<BotConversationItem, { kind: "activity_summary" }>;
  correcting: boolean;
  onCorrectDelegated: (delegatedAnswerId: string, correction: string) => void;
  onOpenTerminal: (terminal: BotTerminalRef) => void;
}) {
  const [expanded, setExpanded] = useState(false);

  return (
    <div data-slot="bot-activity-summary" className="flex flex-col items-start gap-2">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((open) => !open)}
        className="inline-flex h-6.5 cursor-pointer items-center gap-1.5 rounded-capsule border-0 bg-fill-regular px-2.5 text-body text-fg-muted transition-colors outline-none hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
      >
        <span>{item.label}</span>
        <ChevronRight
          aria-hidden="true"
          className={cn("size-3 transition-transform", expanded && "rotate-90")}
        />
      </button>
      {expanded && (
        <div
          data-slot="bot-activity-details"
          className="flex w-full flex-col gap-2 rounded-card bg-fill-regular px-3.5 py-2.5 text-body-sm text-fg-muted"
        >
          {item.entries.map((entry) => {
            if (entry.kind === "delegated_answer") {
              return (
                <DelegatedAnswerEntryRow
                  key={entry.id}
                  entry={entry}
                  correcting={correcting}
                  onCorrect={onCorrectDelegated}
                />
              );
            }
            if (entry.kind === "task_event") {
              return (
                <div
                  key={entry.id}
                  data-slot="activity-task_event"
                  className="flex items-start gap-2"
                >
                  <Terminal
                    aria-hidden="true"
                    className="mt-0.5 size-3.5 flex-none text-fg-subtle"
                  />
                  <span className="min-w-0 flex-1 text-fg">
                    <span className="mr-1.5 font-mono text-caption text-fg-subtle">
                      #{entry.taskNumber}
                    </span>
                    {entry.summary}
                  </span>
                  {entry.terminalRef && (
                    <button
                      type="button"
                      onClick={() => onOpenTerminal(entry.terminalRef!)}
                      className="flex-none cursor-pointer rounded-capsule border-0 bg-transparent px-1.5 text-caption font-medium text-accent hover:bg-fill-hover"
                    >
                      Open terminal
                    </button>
                  )}
                </div>
              );
            }
            return (
              <div
                key={entry.id}
                data-slot={`activity-${entry.kind}`}
                className="flex items-start gap-2"
              >
                {entry.kind === "memory_receipt" || entry.kind === "skill_receipt" ? (
                  <BookMarked
                    aria-hidden="true"
                    className="mt-0.5 size-3.5 flex-none text-accent"
                  />
                ) : entry.kind === "migration_receipt" ? (
                  <ArrowRightLeft
                    aria-hidden="true"
                    className="mt-0.5 size-3.5 flex-none text-accent"
                  />
                ) : (
                  <Wrench aria-hidden="true" className="mt-0.5 size-3.5 flex-none text-fg-subtle" />
                )}
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="text-fg">{entry.summary}</span>
                  {entry.kind === "memory_receipt" && (
                    <span className="font-mono text-caption text-fg-subtle">{entry.addedLine}</span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/**
 * Offline strip rendered directly above the composer when a local Bot's computer is offline (DeskBotChat `env=localOffline`).
 */
export function BotOfflineStrip({
  computerName,
  queuedCount,
  onMoveToCloud,
}: {
  readonly computerName: string;
  readonly queuedCount: number;
  readonly onMoveToCloud: () => void;
}) {
  const queuedPhrase =
    queuedCount > 0
      ? `${computerName} offline · ${queuedCount} ${queuedCount === 1 ? "event" : "events"} queued; resumes when back online`
      : `${computerName} offline; resumes when back online`;
  return (
    <div
      role="status"
      data-slot="bot-offline-strip"
      className="flex min-h-10 items-center gap-2.5 rounded-capsule bg-fill-regular py-1.5 pr-1.5 pl-3.5 text-label text-fg-muted"
    >
      <span
        aria-hidden="true"
        className="size-1.5 flex-none rounded-capsule border border-fg-subtle"
      />
      <span className="min-w-0 flex-1">{queuedPhrase}</span>
      <button
        type="button"
        data-slot="bot-move-to-cloud-button"
        onClick={onMoveToCloud}
        className="h-7 flex-none cursor-pointer rounded-capsule border-0 bg-surface-popover px-3.5 text-label font-semibold text-fg shadow-rest ring-1 ring-line-hair transition-colors outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus"
      >
        Move to cloud environment
      </button>
    </div>
  );
}

/**
 * 100% daily quota lock card replacing the composer while keeping history, tasks,
 * delivery evidence, and terminals viewable (DeskBotChat `env=quotaExhausted`, ADR-0046, Decision 0054).
 */
export function BotQuotaLockCard({
  botName,
  resetTimeLabel,
  onViewPlans,
  onMoveBackToLocal,
}: {
  readonly botName: string;
  readonly resetTimeLabel?: string | undefined;
  readonly onViewPlans: () => void;
  readonly onMoveBackToLocal: () => void;
}) {
  const title = `Today's cloud computer time is used up; ${botName} paused`;
  const body = `New events are queued${resetTimeLabel ? ` and resume at ${resetTimeLabel}` : " and resume tomorrow"}. History, tasks, delivery evidence and terminals stay viewable.`;
  return (
    <section
      aria-label={`${botName} paused`}
      data-slot="bot-quota-lock-card"
      className="flex flex-col gap-3 rounded-card bg-surface-popover p-4.5 shadow-rest ring-1 ring-line-hair"
    >
      <div className="flex items-start gap-3">
        <span
          aria-hidden="true"
          className="grid size-8 flex-none place-items-center rounded-capsule bg-fill-regular text-fg-muted"
        >
          <Lock className="size-4" />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-body-lg font-semibold text-fg">{title}</span>
          <span className="text-body text-fg-muted">{body}</span>
        </div>
      </div>
      <div className="flex justify-end gap-2">
        <Button
          type="button"
          size="small"
          variant="secondary"
          data-slot="bot-view-plans-button"
          onClick={onViewPlans}
        >
          View plans
        </Button>
        <Button
          type="button"
          size="small"
          variant="accent"
          data-slot="bot-move-to-local-button"
          onClick={onMoveBackToLocal}
        >
          Move back to local
        </Button>
      </div>
    </section>
  );
}

/**
 * Single continuous Bot conversation view (DeskBotChat board, Decisions 0050, 0051, 0054, 0055).
 * Floating top Bot name capsule toggles the collapsible right-hand Bot home panel.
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
  const workbench = useWorkbench();
  const desktopBridge = useDesktopBridge();
  const cloudUsage = useCloudUsage();
  const [homeOpen, setHomeOpen] = useState(false);
  const [homeSettingsOpen, setHomeSettingsOpen] = useState(false);
  const [migrationDirection, setMigrationDirection] = useState<"to_cloud" | "to_local" | null>(
    null,
  );
  const [replyingToCard, setReplyingToCard] = useState<BotDecisionCardView | null>(null);
  const [diffViewer, setDiffViewer] = useState<
    | {
        readonly proofId: string;
        readonly initialFilePath?: string | undefined;
        readonly data?: ProofDiffViewerData | undefined;
        readonly loading: boolean;
        readonly error?: string | undefined;
      }
    | undefined
  >(undefined);
  const [mediaViewer, setMediaViewer] = useState<
    | {
        readonly title: string;
        readonly media: readonly BotProofMedia[];
        readonly initialMediaId?: string | undefined;
      }
    | undefined
  >(undefined);
  const [previewBusyProofId, setPreviewBusyProofId] = useState<string | null>(null);
  const [composerDraft, setComposerDraft] = useState("");
  const [claimedWebhookUrl, setClaimedWebhookUrl] = useState<{
    readonly title: string;
    readonly url: string;
    readonly copied: boolean;
  } | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const now = useNow();

  const cloudEnv = cloudUsage.data?.environments.find((env) => env.environmentId === environmentId);
  const waitingForUsage = !workbench.local && cloudUsage.signedIn && cloudUsage.isPending;
  const avoidWake = useBotAvoidWake(
    environmentId,
    cloudEnv !== undefined && (cloudEnv.state !== "running" || Boolean(cloudUsage.data?.exhausted)),
    !waitingForUsage,
  );

  const {
    view,
    isLoading,
    isError,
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
  } = useBotConversation(environmentId, botId, { avoidWake, active: !waitingForUsage });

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

  const { bot, items, documents, tasks, decisionCards, proofs, activeTurn, deleted } = view;
  const cardsById = new Map(decisionCards.map((card) => [card.id, card]));
  const proofsById = new Map(proofs.map((proof) => [proof.id, proof]));

  // Sync multi-device read boundary automatically while viewing this conversation (skipped on zero-wake snapshot reads).
  const lastMarkedRef = useRef<{ botId: string; seq: number }>({ botId: "", seq: 0 });
  const botUnread = bot?.unread ?? false;
  const latestSeq = bot?.lastMessageSeq ?? 0;
  useEffect(() => {
    if (!bot || !botUnread || readOnlySource === "snapshot" || avoidWake) return;
    if (lastMarkedRef.current.botId === bot.id && latestSeq <= lastMarkedRef.current.seq) return;
    lastMarkedRef.current = { botId: bot.id, seq: latestSeq };
    markRead.mutate(latestSeq);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fire once per unread seq boundary
  }, [bot?.id, botUnread, latestSeq, readOnlySource, avoidWake]);

  // Keep latest message / streaming reply in view.
  const liveText = activeTurn ? botReplyText(activeTurn.parts) : "";
  const scrollSignal = `${items.at(-1)?.seq ?? 0}:${liveText.length}`;
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [scrollSignal]);

  if (isLoading) {
    return (
      <main
        aria-label="Loading Bot session"
        className={cn(
          BOT_SESSION_CARD,
          "col-span-full row-span-full items-center justify-center gap-3 p-8",
        )}
      >
        <Skeleton className="h-8 w-48 rounded-capsule" />
        <Skeleton className="h-4 w-72" />
      </main>
    );
  }

  if (deleted || isError || !bot) {
    return (
      <main
        data-slot="bot-not-found"
        aria-label="Bot unavailable"
        className={cn(
          BOT_SESSION_CARD,
          "col-span-full row-span-full items-center justify-center gap-3 p-8 text-center",
        )}
      >
        <h1 className="m-0 text-title font-semibold text-fg">Bot is no longer available</h1>
        <p className="m-0 text-body text-fg-muted">
          This Bot may have been deleted or its computer is currently unreachable.
        </p>
        <Link
          {...workbenchLink(environmentId)}
          className="inline-flex h-8 items-center rounded-capsule bg-fill-regular px-4 text-label font-medium text-fg! no-underline hover:bg-fill-hover"
        >
          Back to workbench
        </Link>
      </main>
    );
  }

  const isQuotaExhausted =
    bot.status === "quota_exhausted" ||
    Boolean((bot.runtime === "cloud" || cloudEnv) && cloudUsage.data?.exhausted);
  const isLocalOffline =
    !isQuotaExhausted && bot.runtime === "local" && readOnlySource === "snapshot";
  const isCloudHibernated =
    !isQuotaExhausted && cloudEnv !== undefined && cloudEnv.state === "hibernated";
  const isPaused = bot.status === "paused";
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

  function handleToggleHome() {
    setHomeSettingsOpen(false);
    setHomeOpen((open) => !open);
  }

  function openBotSettings() {
    setHomeSettingsOpen(true);
    setHomeOpen(true);
  }

  function handleOpenTerminal(terminal: BotTerminalRef) {
    void openTerminal(terminal);
  }

  function handleStop() {
    if (!activeTurn || stopTurn.isPending) return;
    stopTurn.mutate(activeTurn.turnId, { onError: (error) => toast.error(error.message) });
  }

  function handleSend(text: string) {
    if (replyingToCard) {
      const targetCard = replyingToCard;
      setReplyingToCard(null);
      replyDecision.mutate(
        { cardId: targetCard.id, text },
        {
          onError() {
            toast.error("Could not send reply. Please try again.");
          },
        },
      );
      return;
    }
    sendMessage.mutate(text, {
      onError(error) {
        if (isModelNotReadyRefusal(error)) {
          // Nothing was added; the fix card shows from the readiness the refusal streams (decision 0122).
          setComposerDraft(text);
          return;
        }
        toast.error("Could not send message. Please try again.");
      },
    });
  }

  function handleAnswerCard(card: BotDecisionCardView, answer: BotDecisionAnswer) {
    answerDecision.mutate(
      {
        cardId: card.id,
        expectedVersion: card.version,
        answer,
        deviceLabel: "This computer",
      },
      {
        onSuccess(res) {
          if (!res.ok) {
            if (res.reason === "expired") {
              toast.error("This request has expired.");
            } else if (res.reason === "conflict" && res.detail) {
              toast.info(res.detail);
            } else if (res.reason === "already_settled" || res.reason === "conflict") {
              toast.info(
                res.card?.answeredBy
                  ? `Already handled on ${res.card.answeredBy}.`
                  : "Already handled on another device.",
              );
            } else {
              toast.error("Could not submit decision.");
            }
            return;
          }
          if (
            card.kind === "setting" &&
            card.payload.settingKind === "automation" &&
            "decision" in answer &&
            answer.decision === "confirm"
          ) {
            invalidateRoutines();
            claimProposalUrl.mutate(card.id, {
              onSuccess(claimed) {
                if (claimed.oneTimeWebhookUrl) {
                  setClaimedWebhookUrl({
                    title: card.payload.title,
                    url: claimed.oneTimeWebhookUrl,
                    copied: false,
                  });
                }
              },
            });
          }
        },
        onError() {
          toast.error("Could not submit decision. Please try again.");
        },
      },
    );
  }

  function handleCorrectDelegated(delegatedAnswerId: string, correction: string) {
    correctDelegated.mutate(
      { delegatedAnswerId, correction },
      {
        onSuccess() {
          toast.success("Sent correction override.");
        },
        onError() {
          toast.error("Could not send correction override.");
        },
      },
    );
  }

  function handleUpdateAutonomy(autonomyLevel: BotAutonomyLevel) {
    updatePolicy.mutate(
      { autonomyLevel },
      {
        onSuccess() {
          toast.success("Updated autonomy level.");
        },
        onError() {
          toast.error("Could not update autonomy level.");
        },
      },
    );
  }

  function handleSelectTask(taskId: string) {
    const container = scrollRef.current;
    if (!container) return;
    const cards = container.querySelectorAll<HTMLElement>(
      `[data-slot="bot-decision-card"][data-task-id="${CSS.escape(taskId)}"]`,
    );
    const target = cards[cards.length - 1];
    if (target) {
      target.scrollIntoView({ behavior: "smooth", block: "center" });
      target.focus({ preventScroll: true });
    }
  }

  function handleOpenDiff(proofId: string, initialFilePath?: string) {
    const cached = proofsById.get(proofId);
    setDiffViewer({
      proofId,
      ...(initialFilePath !== undefined && { initialFilePath }),
      ...(cached && {
        data: {
          proofId: cached.id,
          taskNumber: cached.taskNumber,
          title: cached.title,
          additions: cached.additions,
          deletions: cached.deletions,
          totalFiles: cached.totalFiles,
          files: cached.files,
        },
      }),
      loading: true,
    });
    void fetchProofDiff(proofId)
      .then((res) => {
        setDiffViewer((current) =>
          current?.proofId === proofId ? { ...current, data: res, loading: false } : current,
        );
      })
      .catch(() => {
        setDiffViewer((current) =>
          current?.proofId === proofId
            ? {
                ...current,
                loading: false,
                ...(current.data === undefined && {
                  error: "Could not load diff. Please retry.",
                }),
              }
            : current,
        );
      });
  }

  function handleOpenLivePreview(proofId: string, wake: boolean) {
    setPreviewBusyProofId(proofId);
    openPreview.mutate(
      { proofId, wake },
      {
        onSuccess(res) {
          setPreviewBusyProofId(null);
          if (res.ok) {
            void launchAuthenticatedPreview({
              bridge: desktopBridge,
              grant: res,
              environmentId,
              workbench,
            }).catch(() => {
              toast.error("Could not open Live Preview.");
            });
          } else if (res.reason === "not_previewable") {
            toast.info(res.note ?? "This change is not previewable.");
          } else if (res.reason === "asleep") {
            toast.info(res.note ?? "Preview is asleep. Use Wake and preview.");
          } else {
            toast.error(res.note ?? "Could not open Live Preview.");
          }
        },
        onError() {
          setPreviewBusyProofId(null);
          toast.error("Could not open Live Preview. Please try again.");
        },
      },
    );
  }

  async function handleSaveDocument(
    kind: BotDocumentKind,
    content: string,
    options?: { readonly silent?: boolean | undefined },
  ) {
    await saveDocument.mutateAsync({ kind, content });
    if (!options?.silent) {
      toast.success(`Saved ${kind === "soul" ? "SOUL.md" : "MEMORY.md"}`);
    }
  }

  function handleTogglePause() {
    updateBot.mutate(
      { action: isPaused ? "resume" : "pause" },
      {
        onSuccess(res) {
          toast.success(
            res.bot.status === "paused" ? `${res.bot.name} paused` : `${res.bot.name} resumed`,
          );
        },
        onError() {
          toast.error("Could not update Bot status.");
        },
      },
    );
  }

  function handleDelete() {
    deleteBot.mutate(undefined, {
      onSuccess() {
        toast.success(`Deleted ${bot?.name ?? "Bot"}`);
        void navigate(workbenchLink(environmentId));
      },
      onError() {
        toast.error("Could not delete Bot.");
      },
    });
  }

  function terminalRefForCard(card: BotDecisionCardView): BotTerminalRef | undefined {
    if (
      card.kind === "question" ||
      card.kind === "guardrail" ||
      card.kind === "error" ||
      card.kind === "delivery"
    ) {
      if (card.payload.terminalRef) return card.payload.terminalRef;
    }
    if (card.taskId) {
      return tasks.find((t) => t.id === card.taskId)?.activeTerminal;
    }
    return undefined;
  }

  return (
    <div data-slot="bot-chat-shell" className="flex min-h-0 min-w-0 flex-1 bg-surface-ground">
      <main aria-label={`${bot.name} session`} className={BOT_SESSION_CARD}>
        {/* Top floating header: collapsed sidebar leading control + centered Bot capsule + Home toggle */}
        <header
          data-slot="bot-chat-header"
          className="relative flex h-13 flex-none items-center justify-center px-4"
        >
          {leading && <div className="absolute left-3 flex items-center gap-1">{leading}</div>}
          <button
            type="button"
            data-slot="bot-header-capsule"
            aria-expanded={homeOpen}
            aria-controls="bot-home"
            onClick={handleToggleHome}
            className="flex h-8.5 cursor-pointer items-center gap-2 rounded-capsule border-0 bg-surface-popover pr-3.5 pl-2 text-body-lg text-fg shadow-rest ring-1 ring-line-hair transition-colors outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus"
          >
            <BotAvatar seed={bot.avatar.seed} tone={bot.avatar.tone} size="sm" muted={isPaused} />
            <span className="font-semibold">{bot.name}</span>
            <span className="text-label font-normal text-fg-subtle">{pillNote}</span>
            {modelReadiness && <BotReadinessStatus readiness={modelReadiness} />}
          </button>
          <div className="absolute right-4 flex items-center gap-2">
            <button
              type="button"
              aria-label="Home"
              aria-pressed={homeOpen}
              aria-controls="bot-home"
              onClick={handleToggleHome}
              className={cn(
                "grid size-8.5 cursor-pointer place-items-center rounded-capsule border-0 shadow-rest ring-1 ring-line-hair transition-colors outline-none focus-visible:ring-2 focus-visible:ring-line-focus",
                homeOpen
                  ? "bg-fill-strong text-fg"
                  : "bg-surface-popover text-fg-muted hover:text-fg",
              )}
            >
              <PanelRight aria-hidden="true" className="size-4" />
            </button>
          </div>
        </header>

        {/* Scrollable message stream (max-width 680px = 170 spacing units) */}
        <div ref={scrollRef} className="flex min-h-0 flex-1 flex-col overflow-auto">
          <div className="mx-auto mt-auto flex w-full max-w-170 flex-col gap-4 px-8 pt-4 pb-4">
            {hasEarlierMessages && (
              <div className="flex justify-center">
                <Button
                  type="button"
                  size="small"
                  variant="secondary"
                  disabled={loadingEarlier}
                  data-slot="bot-load-earlier-button"
                  onClick={() => void loadEarlierMessages()}
                >
                  {loadingEarlier ? "Loading earlier messages…" : "Load earlier messages"}
                </Button>
              </div>
            )}
            {items.map((item) => {
              if (item.kind === "system_notice") {
                if (item.code === "stopped") {
                  return (
                    <p
                      key={item.id}
                      data-slot="bot-turn-stopped"
                      className="m-0 text-caption text-fg-subtle"
                    >
                      {item.text}
                    </p>
                  );
                }
                return (
                  <div
                    key={item.id}
                    role="separator"
                    aria-label={item.code === "created" ? "New" : "Notice"}
                    className="flex items-center gap-2.5 text-caption text-fg-subtle"
                  >
                    <span className="h-px flex-1 bg-line-hair" />
                    <span>{item.text}</span>
                    <span className="h-px flex-1 bg-line-hair" />
                  </div>
                );
              }
              if (item.kind === "decision_card") {
                const card = cardsById.get(item.cardId);
                if (!card) return null;
                const terminal = terminalRefForCard(card);
                const relTime = formatBotRelativeTime(card.settledAt ?? card.createdAt, now);
                const settingContent =
                  card.kind === "setting" && card.payload.settingKind === "connect" ? (
                    <ConnectServicesCardBody
                      environmentId={environmentId}
                      botId={bot.id}
                      details={card.payload.details}
                      disabled={card.status !== "pending"}
                    />
                  ) : card.kind === "setting" && card.payload.settingKind === "automation" ? (
                    <AutomationCardBody details={card.payload.details} />
                  ) : undefined;
                const proofId = card.kind === "delivery" ? card.payload.proofId : undefined;
                const deliveryMedia =
                  card.kind === "delivery"
                    ? (proofsById.get(proofId ?? "")?.media ?? card.payload.media)
                    : undefined;
                return (
                  <BotDecisionCard
                    key={item.id}
                    card={card}
                    currentDeviceLabel="This computer"
                    timeLabel={card.status === "pending" ? `waiting ${relTime}` : relTime}
                    pending={answerDecision.isPending}
                    previewBusy={proofId !== undefined && previewBusyProofId === proofId}
                    onAnswer={(answer) => handleAnswerCard(card, answer)}
                    botName={bot.name}
                    onOpenModelSettings={openBotSettings}
                    onStartReply={() => setReplyingToCard(card)}
                    onReply={(text) => replyDecision.mutate({ cardId: card.id, text })}
                    {...(terminal && { onOpenTerminal: () => handleOpenTerminal(terminal) })}
                    {...(settingContent !== undefined && { settingContent })}
                    {...(proofId && {
                      onOpenPreview: () => handleOpenLivePreview(proofId, false),
                      onWakePreview: () => handleOpenLivePreview(proofId, true),
                      onOpenFileDiff: (filePath) => handleOpenDiff(proofId, filePath),
                    })}
                    {...(deliveryMedia &&
                      deliveryMedia.length > 0 && {
                        onOpenMedia: (mediaId) =>
                          setMediaViewer({
                            title: card.payload.title,
                            media: deliveryMedia,
                            initialMediaId: mediaId,
                          }),
                      })}
                  />
                );
              }
              if (item.kind === "user_message") {
                return (
                  <div
                    key={item.id}
                    data-slot="bot-user-message"
                    data-steered={item.steered ? "true" : undefined}
                    data-reply-card={item.replyToCardId}
                    className="flex max-w-[78%] flex-col gap-1 self-end rounded-bubble bg-fill-regular px-4 py-2 text-body-lg whitespace-pre-wrap text-fg"
                  >
                    {item.replyToCardId && (
                      <span className="inline-flex items-center gap-1 text-caption text-fg-subtle">
                        <Reply aria-hidden="true" className="size-3 flex-none" />
                        <span>
                          {item.replyToTaskNumber ? `#${item.replyToTaskNumber} ` : ""}
                          {item.replyToTitle ?? "Quoted decision"}
                        </span>
                      </span>
                    )}
                    <span>{item.text}</span>
                  </div>
                );
              }
              if (item.kind === "activity_summary") {
                return (
                  <ActivitySummaryRow
                    key={item.id}
                    item={item}
                    correcting={correctDelegated.isPending}
                    onCorrectDelegated={handleCorrectDelegated}
                    onOpenTerminal={handleOpenTerminal}
                  />
                );
              }
              return (
                <p
                  key={item.id}
                  data-slot="bot-assistant-message"
                  className="m-0 text-body-lg whitespace-pre-wrap text-fg"
                >
                  {botReplyText(item.parts)}
                </p>
              );
            })}

            {isFirstMessage && (
              <BotFirstMessagePrompts
                disabled={
                  !canReadLive ||
                  isPaused ||
                  isQuotaExhausted ||
                  modelNotReady ||
                  sendMessage.isPending
                }
                onSelectStarter={handleSend}
                onViewGuardrails={openBotSettings}
              />
            )}

            {activeTurn && (
              <div
                data-slot="bot-streaming-reply"
                role="status"
                aria-live="polite"
                className="flex flex-col gap-1 text-body-lg whitespace-pre-wrap text-fg"
              >
                {liveText ? (
                  <p className="m-0 text-body-lg whitespace-pre-wrap text-fg">{liveText}</p>
                ) : (
                  <span className="text-body text-fg-subtle">{bot.name} is thinking…</span>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Bottom composer or paused notice */}
        <div className="mx-auto flex w-full max-w-170 flex-none flex-col gap-2 px-8 pt-2 pb-5">
          {claimedWebhookUrl && (
            <div
              data-slot="chat-one-time-webhook-url"
              className="flex flex-col gap-2 rounded-card bg-status-attention-dim p-3 ring-1 ring-status-attention-ring"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-label font-semibold text-status-attention">
                  One-time webhook URL ({claimedWebhookUrl.title})
                </span>
                <button
                  type="button"
                  aria-label="Dismiss one-time webhook URL"
                  onClick={() => setClaimedWebhookUrl(null)}
                  className="grid size-6 cursor-pointer place-items-center rounded-capsule border-0 bg-transparent text-fg-muted hover:bg-fill-hover hover:text-fg"
                >
                  <X aria-hidden="true" className="size-3.5" />
                </button>
              </div>
              <span className="text-caption text-fg-muted">
                Shown once only and never echoed in chat. Copy it now before dismissing.
              </span>
              <div className="flex items-center gap-2">
                <code
                  data-slot="chat-one-time-webhook-url-value"
                  className="min-w-0 flex-1 rounded-inner bg-surface-card px-2.5 py-1.5 font-mono text-caption break-all text-fg ring-1 ring-line-hair"
                >
                  {claimedWebhookUrl.url}
                </code>
                <Button
                  type="button"
                  size="small"
                  variant="secondary"
                  onClick={() => {
                    void navigator.clipboard?.writeText(claimedWebhookUrl.url).then(() => {
                      setClaimedWebhookUrl((prev) => (prev ? { ...prev, copied: true } : null));
                      toast.success("Copied webhook URL.");
                    });
                  }}
                >
                  {claimedWebhookUrl.copied ? (
                    <Check aria-hidden="true" className="size-3.5 text-status-done" />
                  ) : (
                    <Copy aria-hidden="true" className="size-3.5" />
                  )}
                  <span>{claimedWebhookUrl.copied ? "Copied" : "Copy"}</span>
                </Button>
              </div>
            </div>
          )}
          {replyingToCard && !isPaused && (
            <div
              data-slot="bot-reply-quote-bar"
              className="flex items-center gap-2 rounded-capsule bg-fill-regular px-3.5 py-1.5 text-label text-fg-muted"
            >
              <Reply aria-hidden="true" className="size-3.5 flex-none text-fg-subtle" />
              <span className="min-w-0 flex-1 truncate">
                Replying to{" "}
                {replyingToCard.taskNumber !== undefined ? `#${replyingToCard.taskNumber} ` : ""}
                {replyingToCard.payload.title}
              </span>
              <button
                type="button"
                aria-label="Cancel quoted reply"
                onClick={() => setReplyingToCard(null)}
                className="grid size-5 flex-none cursor-pointer place-items-center rounded-capsule border-0 bg-transparent text-fg-subtle hover:bg-fill-hover hover:text-fg"
              >
                <X aria-hidden="true" className="size-3" />
              </button>
            </div>
          )}

          {isQuotaExhausted ? (
            <BotQuotaLockCard
              botName={bot.name}
              resetTimeLabel={resetTimeLabel}
              onViewPlans={() => void navigate(settingsLink("plan"))}
              onMoveBackToLocal={() => setMigrationDirection("to_local")}
            />
          ) : isPaused ? (
            <section
              aria-label={`${bot.name} paused`}
              className="flex items-center justify-between gap-3 rounded-card bg-surface-popover px-4.5 py-3.5 shadow-rest ring-1 ring-line-hair"
            >
              <div className="flex items-center gap-3">
                <span className="grid size-8 flex-none place-items-center rounded-capsule bg-fill-regular text-fg-muted">
                  <Pause aria-hidden="true" className="size-4" />
                </span>
                <div className="flex flex-col">
                  <span className="text-body font-semibold text-fg">{bot.name} is paused</span>
                  <span className="text-label text-fg-muted">
                    History and Materials remain viewable. Resume to continue chatting.
                  </span>
                </div>
              </div>
              <Button
                type="button"
                size="small"
                variant="primary"
                disabled={updateBot.isPending || !canReadLive}
                onClick={handleTogglePause}
              >
                Resume
              </Button>
            </section>
          ) : (
            <div className="flex flex-col gap-2">
              {isLocalOffline && (
                <BotOfflineStrip
                  computerName={computerName}
                  queuedCount={offlineQueuedCount}
                  onMoveToCloud={() => setMigrationDirection("to_cloud")}
                />
              )}
              {modelReadiness && (
                <BotModelFix
                  environmentId={environmentId}
                  botId={bot.id}
                  botName={bot.name}
                  runtime={bot.runtime}
                  readiness={modelReadiness}
                  onOpenModelSettings={openBotSettings}
                />
              )}
              <SlashSkillMenu
                suggestions={slashSuggestions}
                onSelect={(skill) =>
                  setComposerDraft(applySlashSkillSelection(skill.slug, composerDraft))
                }
              />
              <MessageComposer
                label={`Message ${bot.name}`}
                actions={
                  <>
                    <DropdownMenuLabel>Skills</DropdownMenuLabel>
                    {enabledSkills.length === 0 && (
                      <DropdownMenuItem disabled>No skills enabled</DropdownMenuItem>
                    )}
                    {enabledSkills.map((skill) => (
                      <DropdownMenuItem
                        key={skill.id}
                        onSelect={() => {
                          const invocation = parseSlashSkillInvocation(composerDraft);
                          setComposerDraft(
                            invocation
                              ? applySlashSkillSelection(skill.slug, composerDraft)
                              : `/${skill.slug} ${composerDraft.trimStart()}`,
                          );
                        }}
                      >
                        <span className="font-mono">/{skill.slug}</span>
                        {skill.tainted && (
                          <span className="text-caption text-status-attention">Untrusted</span>
                        )}
                      </DropdownMenuItem>
                    ))}
                  </>
                }
                disabled={!canReadLive}
                sendDisabled={modelNotReady && !replyingToCard}
                value={composerDraft}
                onValueChange={setComposerDraft}
                placeholder={
                  replyingToCard
                    ? `Reply to ${replyingToCard.payload.title}…`
                    : isFirstMessage
                      ? `Message ${bot.name}`
                      : "Assign work, type / to invoke a skill, or say a settings change"
                }
                onSend={handleSend}
                onStop={
                  canReadLive && !replyingToCard && (activeTurn || stopTurn.isPending)
                    ? handleStop
                    : undefined
                }
                stopping={stopTurn.isPending}
              />
            </div>
          )}
        </div>
      </main>

      {homeOpen && (
        <BotHomePanel
          modelReadiness={view.modelReadiness}
          environmentId={environmentId}
          bot={bot}
          tasks={tasks}
          decisionCards={decisionCards}
          proofs={proofs}
          documents={documents}
          savingDocument={saveDocument.isPending}
          updatingBot={updateBot.isPending}
          updatingPolicy={updatePolicy.isPending}
          deletingBot={deleteBot.isPending}
          onClose={() => {
            setHomeOpen(false);
            setHomeSettingsOpen(false);
          }}
          settingsOpen={homeSettingsOpen}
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
          cloudUsage={cloudUsage.data}
          offlineInfo={
            isLocalOffline ? { computerName, queuedCount: offlineQueuedCount } : undefined
          }
          triggersAndAutomationsSlot={
            canReadLive && (
              <TriggersAndAutomationsSection environmentId={environmentId} botId={bot.id} />
            )
          }
          connectedServicesSlot={
            canReadLive && <ConnectedServicesSection environmentId={environmentId} botId={bot.id} />
          }
        />
      )}

      <BotMigrationDialog
        open={migrationDirection !== null}
        onOpenChange={(open) => {
          if (!open) setMigrationDirection(null);
        }}
        bot={bot}
        sourceEnvironmentId={environmentId}
        direction={migrationDirection ?? (bot.runtime === "cloud" ? "to_local" : "to_cloud")}
      />

      <BotProofDiffDialog
        open={diffViewer !== undefined}
        data={diffViewer?.data}
        initialFilePath={diffViewer?.initialFilePath}
        loading={diffViewer?.loading}
        error={diffViewer?.error}
        onRetry={
          diffViewer
            ? () => handleOpenDiff(diffViewer.proofId, diffViewer.initialFilePath)
            : undefined
        }
        onOpenChange={(open) => {
          if (!open) setDiffViewer(undefined);
        }}
      />

      <BotProofMediaDialog
        open={mediaViewer !== undefined}
        title={mediaViewer?.title ?? ""}
        media={mediaViewer?.media ?? []}
        initialMediaId={mediaViewer?.initialMediaId}
        onOpenChange={(open) => {
          if (!open) setMediaViewer(undefined);
        }}
      />
    </div>
  );
}
