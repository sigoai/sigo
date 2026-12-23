import type { BotConversationStore } from "@sigo/bots/client";
import type { BotActivityEntry, BotTerminalRef } from "@sigo/bots/contract";
import { useBotLiveActivity } from "@sigo/bots/headless";
import {
  ArrowRightLeft,
  BookMarked,
  CheckCircle2,
  ChevronRight,
  MessageSquareReply,
  Terminal,
  Wrench,
} from "lucide-react";
import { useState } from "react";

import { Button, cn } from "../../ui/index.ts";

function DelegatedAnswerEntryRow({
  entry,
  correcting,
  onCorrect,
}: {
  entry: Extract<BotActivityEntry, { kind: "delegated_answer" }>;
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

interface ActivityActions {
  readonly correcting: boolean;
  readonly onCorrectDelegated: (delegatedAnswerId: string, correction: string) => void;
  readonly onOpenTerminal: (terminal: BotTerminalRef) => void;
}

export function BotLiveActivity({
  conversation,
  turnId,
  ...actions
}: ActivityActions & {
  readonly conversation: BotConversationStore;
  readonly turnId: string;
}) {
  const { visible, label, entries } = useBotLiveActivity(conversation, turnId);
  return visible ? <ActivitySummaryRow {...actions} label={label} entries={entries} live /> : null;
}

export function ActivitySummaryRow({
  label,
  entries,
  live = false,
  correcting,
  onCorrectDelegated,
  onOpenTerminal,
}: ActivityActions & {
  readonly label: string;
  readonly entries: readonly BotActivityEntry[];
  readonly live?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);

  return (
    <div
      data-slot={live ? "bot-live-activity" : "bot-activity-summary"}
      className="flex flex-col items-start gap-2"
    >
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((open) => !open)}
        // A quiet text line like the session Chat's `Worked for` fold (DeskBotChat board).
        className="inline-flex h-6 cursor-pointer items-center gap-1.5 rounded-row border-0 bg-transparent p-0 text-body text-fg-subtle transition-colors outline-none hover:text-fg-muted focus-visible:ring-2 focus-visible:ring-line-focus"
      >
        {live && (
          <span
            aria-hidden="true"
            className="size-1.5 shrink-0 rounded-capsule bg-fg-muted motion-safe:animate-pulse"
          />
        )}
        <span>{label}</span>
        <ChevronRight
          aria-hidden="true"
          className={cn("size-3 transition-transform", expanded && "rotate-90")}
        />
      </button>
      {expanded && entries.length > 0 && (
        <div
          data-slot="bot-activity-details"
          className="flex w-full flex-col gap-2 rounded-card bg-fill-regular px-3.5 py-2.5 text-body-sm text-fg-muted"
        >
          {entries.map((entry) => {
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
                      className="flex-none cursor-pointer rounded-capsule border-0 bg-transparent px-1.5 text-caption font-medium text-accent underline underline-offset-2 hover:bg-fill-hover"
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
