import {
  formatBotRelativeTime,
  type BotDecisionAnswer,
  type BotProofMedia,
  type BotTaskInboxEntry,
} from "@sigo/bots/contract";
import type { InboxEntry, TerminalReference } from "@sigo/terminals/contract";
import { useEffect, useState } from "react";

import { BotAvatar, BotDecisionCard, toast } from "../../ui/index.ts";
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
import {
  QueueDonePanel,
  QueueFooter,
  QueueProgressHeader,
  QueueTerminalPanel,
} from "./queue-mode-chrome.tsx";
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
        id: `term:${entry.reference.environmentId}:${entry.reference.coreId}:${entry.reference.terminalId}`,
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
        <QueueProgressHeader
          progressSlots={progressSlots}
          totalCount={totalCount}
          handledCount={handledCount}
          progressText={progressText}
          isDone={isDone}
          onClose={onClose}
        />

        {/* Center stage */}
        <div className="flex min-h-0 w-full flex-1 flex-col items-center justify-center overflow-auto py-4">
          {isDone ? (
            <QueueDonePanel handledCount={handledCount} onClose={onClose} />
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
                  onOpenTerminal: () => {
                    const ref = currentItem.entry.terminalRef!;
                    openTerminalTarget({
                      environmentId: ref.environmentId,
                      coreId: ref.coreId,
                      terminalId: ref.address,
                    });
                  },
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
            <QueueTerminalPanel
              entry={currentItem.entry}
              onOpen={() => openTerminalTarget(currentItem.entry.reference)}
            />
          ) : null}
        </div>

        {!isDone && <QueueFooter nextItem={nextItem} onSkip={skipCurrent} />}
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
