import {
  formatBotRelativeTime,
  type BotDecisionAnswer,
  type BotProofMedia,
  type BotTaskInboxEntry,
} from "@sigo/bots/contract";
import type { InboxEntry, TerminalReference } from "@sigo/terminals/contract";
import { Check, Terminal } from "lucide-react";
import { useEffect, useState } from "react";

import { BotAvatar, BotDecisionCard, Button, cn, StatusDot, toast } from "../../ui/index.ts";
import {
  BotProofDiffDialog,
  BotProofMediaDialog,
  type ProofDiffViewerData,
} from "../bots/bot-proof-viewers.tsx";
import { useBotInboxActions } from "../bots/bots-api.ts";
import { launchAuthenticatedPreview } from "../bots/live-preview-launch.ts";
import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import { useNow } from "../workbench/use-now.ts";
import { useWorkbench } from "../workbench/workbench-context.ts";
import { useOpenWorkbenchTerminal } from "./use-inbox-navigation.ts";

type QueueItem =
  | { readonly kind: "bot_task"; readonly id: string; readonly entry: BotTaskInboxEntry }
  | { readonly kind: "terminal"; readonly id: string; readonly entry: InboxEntry };

/**
 * Full-screen "Handle one by one" Queue mode overlay (DeskQueue board, Decision 0050 / 0053).
 * Surfaces pending Bot DecisionCards and terminal attention entries sequentially, settling via CAS
 * and advancing automatically until all items are cleared.
 */
export function QueueModeDialog({
  open,
  botTasks,
  terminalEntries,
  onClose,
}: {
  open: boolean;
  botTasks: readonly BotTaskInboxEntry[];
  terminalEntries: readonly InboxEntry[];
  onClose: () => void;
}) {
  if (!open) return null;
  return (
    <QueueModeDialogContent
      botTasks={botTasks}
      terminalEntries={terminalEntries}
      onClose={onClose}
    />
  );
}

function QueueModeDialogContent({
  botTasks,
  terminalEntries,
  onClose,
}: {
  botTasks: readonly BotTaskInboxEntry[];
  terminalEntries: readonly InboxEntry[];
  onClose: () => void;
}) {
  const openTerminal = useOpenWorkbenchTerminal();
  const workbench = useWorkbench();
  const desktopBridge = useDesktopBridge();
  const now = useNow();
  const { answerCard, replyCard, openPreview, fetchProofDiff } = useBotInboxActions();
  const [handledIds, setHandledIds] = useState<ReadonlySet<string>>(() => new Set());
  const [skippedIds, setSkippedIds] = useState<readonly string[]>([]);
  const [diffViewer, setDiffViewer] = useState<
    | {
        readonly environmentId: string;
        readonly botId: string;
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

  const allItems: QueueItem[] = [
    ...botTasks
      .filter((entry) => entry.inboxGroup === "attention" && entry.pendingCard !== undefined)
      .map((entry) => ({
        kind: "bot_task" as const,
        id: `bot:${entry.taskId}:${entry.pendingCard?.id ?? ""}`,
        entry,
      })),
    ...terminalEntries
      .filter((entry) => entry.group === "attention" && !entry.mark.muted)
      .map((entry) => ({
        kind: "terminal" as const,
        id: `term:${entry.reference.environmentId}:${entry.reference.coreId}:${entry.reference.address}`,
        entry,
      })),
  ];

  const remaining = allItems.filter((item) => !handledIds.has(item.id));
  const orderedRemaining = [
    ...remaining.filter((item) => !skippedIds.includes(item.id)),
    ...remaining.filter((item) => skippedIds.includes(item.id)),
  ];

  const currentItem = orderedRemaining[0];
  const nextItem = orderedRemaining[1];
  const progressSlots: readonly {
    readonly id: string;
    readonly state: "done" | "active" | "todo";
  }[] = [
    ...[...handledIds].map((id) => ({ id: `done:${id}`, state: "done" as const })),
    ...orderedRemaining.map((item, position) => ({
      id: `rem:${item.id}`,
      state: position === 0 ? ("active" as const) : ("todo" as const),
    })),
  ];
  const totalCount = progressSlots.length;
  const handledCount = handledIds.size;
  const isDone = !currentItem;

  function skipCurrent() {
    if (!currentItem || orderedRemaining.length <= 1) return;
    setSkippedIds((prev) => [...prev.filter((id) => id !== currentItem.id), currentItem.id]);
  }

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      } else if ((event.metaKey || event.ctrlKey) && event.key === "ArrowRight") {
        event.preventDefault();
        skipCurrent();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- handles Escape & Cmd+ArrowRight while dialog is open
  }, [currentItem?.id, orderedRemaining.length]);

  function markHandled(itemId: string) {
    setHandledIds((prev) => new Set([...prev, itemId]));
  }

  function handleAnswerBotCard(
    item: Extract<QueueItem, { kind: "bot_task" }>,
    answer: BotDecisionAnswer,
  ) {
    const card = item.entry.pendingCard;
    if (!card) return;
    answerCard.mutate(
      {
        environmentId: item.entry.environmentId,
        botId: item.entry.botId,
        cardId: card.id,
        expectedVersion: card.version,
        answer,
        deviceLabel: "This computer",
      },
      {
        onSuccess(res) {
          if (res.ok) {
            markHandled(item.id);
          } else if (res.reason === "already_settled" || res.reason === "conflict") {
            toast.info(
              res.card?.answeredBy
                ? `Already handled on ${res.card.answeredBy}.`
                : "Already handled on another device.",
            );
            markHandled(item.id);
          } else if (res.reason === "expired") {
            toast.error("This request has expired.");
            markHandled(item.id);
          } else {
            toast.error("Could not submit decision.");
          }
        },
        onError() {
          toast.error("Could not submit decision. Please try again.");
        },
      },
    );
  }

  function handleReplyBotCard(item: Extract<QueueItem, { kind: "bot_task" }>, text: string) {
    const card = item.entry.pendingCard;
    if (!card) return;
    replyCard.mutate(
      {
        environmentId: item.entry.environmentId,
        botId: item.entry.botId,
        cardId: card.id,
        text,
      },
      {
        onSuccess() {
          toast.success("Sent reply to task.");
        },
        onError() {
          toast.error("Could not send reply.");
        },
      },
    );
  }

  function openTerminalTarget(reference: TerminalReference) {
    onClose();
    void openTerminal(reference);
  }

  function handleOpenQueueDiff(
    item: Extract<QueueItem, { kind: "bot_task" }>,
    proofId: string,
    initialFilePath?: string,
  ) {
    setDiffViewer({
      environmentId: item.entry.environmentId,
      botId: item.entry.botId,
      proofId,
      ...(initialFilePath !== undefined && { initialFilePath }),
      loading: true,
    });
    void fetchProofDiff({
      environmentId: item.entry.environmentId,
      botId: item.entry.botId,
      proofId,
    })
      .then((res) => {
        setDiffViewer((current) =>
          current?.proofId === proofId ? { ...current, data: res, loading: false } : current,
        );
      })
      .catch(() => {
        setDiffViewer((current) =>
          current?.proofId === proofId
            ? { ...current, loading: false, error: "Could not load diff. Please retry." }
            : current,
        );
      });
  }

  function handleOpenQueuePreview(
    item: Extract<QueueItem, { kind: "bot_task" }>,
    proofId: string,
    wake: boolean,
  ) {
    openPreview.mutate(
      {
        environmentId: item.entry.environmentId,
        botId: item.entry.botId,
        proofId,
        wake,
      },
      {
        onSuccess(res) {
          if (res.ok) {
            void launchAuthenticatedPreview({
              bridge: desktopBridge,
              grant: res,
              environmentId: item.entry.environmentId,
              workbench,
            }).catch(() => {
              toast.error("Could not open Live Preview.");
            });
          } else {
            toast.info(res.note ?? "Live preview is not ready.");
          }
        },
        onError() {
          toast.error("Could not open Live Preview.");
        },
      },
    );
  }

  const currentIndex = Math.min(totalCount, handledCount + 1);
  const progressText = isDone
    ? `${handledCount} / ${totalCount} handled`
    : `${currentIndex} / ${totalCount}`;

  return (
    <div className="fixed inset-0 z-50 flex flex-col items-center bg-fill-scrim p-6 backdrop-blur-md">
      <section
        role="dialog"
        aria-modal="true"
        aria-label="Handle one by one"
        data-slot="queue-mode-dialog"
        className="flex min-h-0 w-full max-w-240 flex-1 flex-col items-center gap-3.5"
      >
        {/* Top floating capsule header */}
        <header className="flex h-11 w-full flex-none items-center gap-3 rounded-capsule bg-surface-popover pr-2 pl-4.5 shadow-rest ring-1 ring-line-hair">
          <span className="text-body-lg font-semibold text-fg">Handle one by one</span>
          {totalCount > 0 && (
            <div
              role="progressbar"
              aria-label="Progress"
              aria-valuemin={0}
              aria-valuemax={totalCount}
              aria-valuenow={handledCount}
              className="flex items-center gap-1"
            >
              {progressSlots.map((slot) => (
                <span
                  key={slot.id}
                  className={cn(
                    "h-1 w-5.5 rounded-capsule",
                    isDone || slot.state === "done"
                      ? "bg-status-done"
                      : slot.state === "active"
                        ? "bg-status-attention"
                        : "bg-fill-strong",
                  )}
                />
              ))}
            </div>
          )}
          <span className="text-label text-fg-muted">{progressText}</span>
          <span className="flex-1" />
          <button
            type="button"
            data-slot="queue-exit-button"
            onClick={onClose}
            className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-capsule border-0 bg-fill-regular pr-1.5 pl-3 text-label text-fg-muted transition-colors outline-none hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
          >
            <span>Exit</span>
            <kbd className="inline-flex h-4.5 items-center rounded-capsule bg-fill-regular px-1.75 font-sans text-caption text-fg-subtle">
              esc
            </kbd>
          </button>
        </header>

        {/* Center stage */}
        <div className="flex min-h-0 w-full flex-1 flex-col items-center justify-center overflow-auto py-4">
          {isDone ? (
            <div
              role="status"
              data-slot="queue-done-panel"
              className="flex w-full max-w-105 flex-col items-center gap-2.5 rounded-panel bg-surface-card p-7 text-center shadow-modal ring-1 ring-line-hair"
            >
              <span className="grid size-11 place-items-center rounded-capsule bg-status-done-dim text-status-done">
                <Check aria-hidden="true" className="size-5.5" />
              </span>
              <h2 className="m-0 mt-1 text-title font-semibold text-fg">All done</h2>
              <p className="m-0 text-body text-fg-muted">
                Handled {handledCount} {handledCount === 1 ? "request" : "requests"}. Everything is
                back in motion.
              </p>
              <div className="mt-2.5 flex gap-2">
                <Button type="button" variant="primary" onClick={onClose}>
                  <span>Back to workbench</span>
                  <kbd className="ml-1 font-sans text-caption opacity-75">esc</kbd>
                </Button>
              </div>
            </div>
          ) : currentItem?.kind === "bot_task" && currentItem.entry.pendingCard ? (
            <div className="flex w-full max-w-160 flex-col gap-3">
              <div className="flex items-center gap-2 px-1">
                <BotAvatar
                  seed={currentItem.entry.botAvatar.seed}
                  tone={currentItem.entry.botAvatar.tone}
                  size="sm"
                />
                <span className="text-body-lg font-semibold text-fg">
                  {currentItem.entry.botName}
                </span>
                <span className="font-mono text-caption text-fg-subtle">
                  #{currentItem.entry.taskNumber}
                </span>
              </div>
              <BotDecisionCard
                card={currentItem.entry.pendingCard}
                currentDeviceLabel="This computer"
                timeLabel={`waiting ${formatBotRelativeTime(currentItem.entry.since, now)}`}
                pending={answerCard.isPending}
                previewBusy={openPreview.isPending}
                onAnswer={(answer) => handleAnswerBotCard(currentItem, answer)}
                onReply={(text) => handleReplyBotCard(currentItem, text)}
                {...(currentItem.entry.terminalRef && {
                  onOpenTerminal: () => openTerminalTarget(currentItem.entry.terminalRef!),
                })}
                {...(currentItem.entry.pendingCard.kind === "delivery" &&
                  currentItem.entry.pendingCard.payload.proofId && {
                    onOpenPreview: () =>
                      handleOpenQueuePreview(
                        currentItem,
                        currentItem.entry.pendingCard?.kind === "delivery"
                          ? (currentItem.entry.pendingCard.payload.proofId ?? "")
                          : "",
                        false,
                      ),
                    onWakePreview: () =>
                      handleOpenQueuePreview(
                        currentItem,
                        currentItem.entry.pendingCard?.kind === "delivery"
                          ? (currentItem.entry.pendingCard.payload.proofId ?? "")
                          : "",
                        true,
                      ),
                    onOpenFileDiff: (filePath) =>
                      handleOpenQueueDiff(
                        currentItem,
                        currentItem.entry.pendingCard?.kind === "delivery"
                          ? (currentItem.entry.pendingCard.payload.proofId ?? "")
                          : "",
                        filePath,
                      ),
                  })}
                {...(currentItem.entry.pendingCard.kind === "delivery" &&
                  currentItem.entry.pendingCard.payload.media &&
                  currentItem.entry.pendingCard.payload.media.length > 0 && {
                    onOpenMedia: (mediaId) => {
                      const card = currentItem.entry.pendingCard;
                      if (card?.kind === "delivery" && card.payload.media) {
                        setMediaViewer({
                          title: card.payload.title,
                          media: card.payload.media,
                          initialMediaId: mediaId,
                        });
                      }
                    },
                  })}
              />
            </div>
          ) : currentItem?.kind === "terminal" ? (
            <div className="flex w-full max-w-160 flex-col gap-3 rounded-card bg-surface-card p-5 shadow-modal ring-1 ring-line-hair">
              <div className="flex items-center gap-2">
                <StatusDot status="attention" variant="dot" />
                <h2 className="m-0 text-body-lg font-semibold text-fg">
                  {currentItem.entry.title}
                </h2>
              </div>
              {currentItem.entry.message && (
                <p className="m-0 text-body text-fg-muted">{currentItem.entry.message}</p>
              )}
              <div className="flex justify-end gap-2 pt-2">
                <Button
                  type="button"
                  variant="primary"
                  onClick={() => openTerminalTarget(currentItem.entry.reference)}
                >
                  <Terminal aria-hidden="true" className="size-3.5" />
                  <span>Open terminal</span>
                </Button>
              </div>
            </div>
          ) : null}
        </div>

        {/* Bottom capsule footer */}
        {!isDone &&
          (nextItem ? (
            <footer className="flex h-11 w-full flex-none items-center gap-2.5 rounded-capsule bg-surface-popover pr-2 pl-4.5 shadow-rest ring-1 ring-line-hair">
              <span className="text-label text-fg-subtle">Next</span>
              <StatusDot status="attention" variant="dot" />
              <span className="font-medium text-fg">
                {nextItem.kind === "bot_task"
                  ? `#${nextItem.entry.taskNumber} ${nextItem.entry.title}`
                  : nextItem.entry.title}
              </span>
              <span className="min-w-0 flex-1 truncate text-fg-muted">
                {nextItem.kind === "bot_task"
                  ? nextItem.entry.botName
                  : (nextItem.entry.message ?? "")}
              </span>
              <button
                type="button"
                data-slot="queue-skip-button"
                onClick={skipCurrent}
                className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-capsule border-0 bg-fill-regular pr-1.5 pl-3 text-label text-fg-muted transition-colors outline-none hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
              >
                <span>Skip</span>
                <kbd className="inline-flex h-4.5 items-center rounded-capsule bg-fill-regular px-1.75 font-sans text-caption text-fg-subtle">
                  ⌘→
                </kbd>
              </button>
            </footer>
          ) : (
            <footer className="flex h-10 flex-none items-center text-label text-fg-subtle">
              This is the last one; back to the workbench after replying
            </footer>
          ))}
      </section>

      <BotProofDiffDialog
        open={diffViewer !== undefined}
        data={diffViewer?.data}
        initialFilePath={diffViewer?.initialFilePath}
        loading={diffViewer?.loading}
        error={diffViewer?.error}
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
