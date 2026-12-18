import type { BotTaskInboxEntry } from "@sigo/bots/contract";
import { permissionPromptCard } from "@sigo/conversations/headless";
import { QUICK_REPLY_KEYS, type InboxEntry, type QuickReplyKey } from "@sigo/terminals/contract";
import { Check, Terminal } from "lucide-react";

import { Button, RequestCard, StatusDot, cn, toast } from "../../ui/index.ts";
import { computerClient, type ComputerScope } from "../environment/environment-api.ts";
import { replyToRequest } from "./inbox-api.ts";

export type QueueItem =
  | { readonly kind: "bot_task"; readonly id: string; readonly entry: BotTaskInboxEntry }
  | { readonly kind: "terminal"; readonly id: string; readonly entry: InboxEntry };

/** Builds the sequential "Handle one by one" queue of pending Bot decisions and terminal attention entries. */
export function buildWebQueueItems(
  botTasks: readonly BotTaskInboxEntry[],
  terminalEntries: readonly InboxEntry[],
): QueueItem[] {
  return [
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
}

/** Sends a quick-reply key for a queued terminal permission request, or opens the terminal if unavailable. */
export function answerQueuedTerminal(
  scope: ComputerScope,
  entry: InboxEntry,
  key: string,
  onHandled: () => void,
  onOpenTerminal: () => void,
): void {
  const request = entry.request;
  if (!request || !(QUICK_REPLY_KEYS as readonly string[]).includes(key)) {
    onOpenTerminal();
    return;
  }
  const client = computerClient(scope, entry.reference.environmentId);
  void replyToRequest(client, request, { kind: "key", key: key as QuickReplyKey }).then(
    (res) => {
      if (res.status !== "sent") toast.info("This request is no longer active.");
      onHandled();
    },
    () => {
      toast.error("Could not confirm the key reached the terminal. Check the terminal first.");
    },
  );
}

export function QueueProgressHeader({
  progressSlots,
  totalCount,
  handledCount,
  progressText,
  isDone,
  onClose,
}: {
  readonly progressSlots: readonly {
    readonly id: string;
    readonly state: "done" | "active" | "todo";
  }[];
  readonly totalCount: number;
  readonly handledCount: number;
  readonly progressText: string;
  readonly isDone: boolean;
  readonly onClose: () => void;
}) {
  return (
    <header
      data-slot="queue-mode-header"
      className="flex h-11 w-full flex-none items-center gap-3 rounded-capsule bg-surface-popover pr-2 pl-4.5 shadow-rest ring-1 ring-line-hair"
    >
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
  );
}

export function QueueDonePanel({
  handledCount,
  onClose,
}: {
  readonly handledCount: number;
  readonly onClose: () => void;
}) {
  return (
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
        Handled {handledCount} {handledCount === 1 ? "request" : "requests"}. Everything is back in
        motion.
      </p>
      <div className="mt-2.5 flex gap-2">
        <Button type="button" variant="primary" onClick={onClose}>
          <span>Back to workbench</span>
          <kbd className="ml-1 font-sans text-caption opacity-75">esc</kbd>
        </Button>
      </div>
    </div>
  );
}

export function QueueTerminalPanel({
  entry,
  now = 0,
  onKey,
  onOpen,
}: {
  readonly entry: InboxEntry;
  readonly now?: number | undefined;
  readonly onKey?: ((key: string) => void) | undefined;
  readonly onOpen: () => void;
}) {
  const permissionCard = entry.permission
    ? permissionPromptCard(
        `queue:${entry.reference.coreId}:${entry.reference.terminalId}:${entry.turn}`,
        entry.permission,
      )
    : undefined;
  return (
    <div
      data-slot="queue-terminal-panel"
      className="flex w-full max-w-160 flex-col gap-3 rounded-card bg-surface-card p-5 shadow-modal ring-1 ring-line-hair"
    >
      <div className="flex items-center gap-2">
        <StatusDot status="attention" variant="dot" />
        <h2 className="m-0 text-body-lg font-semibold text-fg">{entry.title}</h2>
      </div>
      {permissionCard && onKey ? (
        <RequestCard
          waitedSince={entry.since}
          now={now}
          question={permissionCard.question}
          options={permissionCard.options}
          {...(permissionCard.tool && { tool: permissionCard.tool })}
          onKey={onKey}
          onTerminal={onOpen}
        />
      ) : (
        <>
          {entry.message && <p className="m-0 text-body text-fg-muted">{entry.message}</p>}
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="primary" onClick={onOpen}>
              <Terminal aria-hidden="true" className="size-3.5" />
              <span>Open terminal</span>
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

export function QueueFooter({
  nextItem,
  onSkip,
}: {
  readonly nextItem:
    | { readonly kind: "bot_task"; readonly entry: BotTaskInboxEntry }
    | { readonly kind: "terminal"; readonly entry: InboxEntry }
    | undefined;
  readonly onSkip: () => void;
}) {
  if (!nextItem) {
    return (
      <footer className="flex h-10 flex-none items-center text-label text-fg-subtle">
        This is the last one; back to the workbench after replying
      </footer>
    );
  }
  return (
    <footer className="flex h-11 w-full flex-none items-center gap-2.5 rounded-capsule bg-surface-popover pr-2 pl-4.5 shadow-rest ring-1 ring-line-hair">
      <span className="text-label text-fg-subtle">Next</span>
      <StatusDot status="attention" variant="dot" />
      <span className="font-medium text-fg">
        {nextItem.kind === "bot_task"
          ? `#${nextItem.entry.taskNumber} ${nextItem.entry.title}`
          : nextItem.entry.title}
      </span>
      <span className="min-w-0 flex-1 truncate text-fg-muted">
        {nextItem.kind === "bot_task" ? nextItem.entry.botName : (nextItem.entry.message ?? "")}
      </span>
      <button
        type="button"
        data-slot="queue-skip-button"
        onClick={onSkip}
        className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-capsule border-0 bg-fill-regular pr-1.5 pl-3 text-label text-fg-muted transition-colors outline-none hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
      >
        <span>Skip</span>
        <kbd className="inline-flex h-4.5 items-center rounded-capsule bg-fill-regular px-1.75 font-sans text-caption text-fg-subtle">
          ⌘→
        </kbd>
      </button>
    </footer>
  );
}
