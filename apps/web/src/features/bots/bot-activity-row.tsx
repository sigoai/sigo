import type { BotConversationStore } from "@sigo/bots/client";
import type { BotActivityEntry } from "@sigo/bots/contract";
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

import { cn } from "../../ui/index.ts";

/** What a Bot answered for its owner before Local Tasks. Newer answers have a card of their own. */
function DelegatedAnswerEntryRow({
  entry,
}: {
  readonly entry: Extract<BotActivityEntry, { kind: "delegated_answer" }>;
}) {
  return (
    <div data-slot="activity-delegated_answer" className="flex items-start gap-2">
      <MessageSquareReply
        aria-hidden="true"
        className="mt-0.5 size-3.5 flex-none text-status-attention"
      />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-fg">
          Answered automatically: <span className="font-medium">{entry.answer}</span>
        </span>
        <span className="text-label text-fg-subtle">{entry.question}</span>
        {entry.corrected && entry.correctionText && (
          <span className="inline-flex items-center gap-1 text-label text-status-done">
            <CheckCircle2 aria-hidden="true" className="size-3 flex-none" />
            <span>Corrected: {entry.correctionText}</span>
          </span>
        )}
      </div>
    </div>
  );
}

export function BotLiveActivity({
  conversation,
  turnId,
}: {
  readonly conversation: BotConversationStore;
  readonly turnId: string;
}) {
  const { visible, label, entries } = useBotLiveActivity(conversation, turnId);
  return visible ? <ActivitySummaryRow label={label} entries={entries} live /> : null;
}

export function ActivitySummaryRow({
  label,
  entries,
  live = false,
}: {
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
        <span className={cn(live && "chat-light")}>{label}</span>
        <ChevronRight
          aria-hidden="true"
          className={cn("size-3 transition-transform", expanded && "rotate-90")}
        />
      </button>
      {expanded && entries.length > 0 && (
        <div
          data-slot="bot-activity-details"
          className="flex w-full flex-col gap-2 rounded-card bg-fill-regular px-3.5 py-2.5 text-label leading-4.5 text-fg-muted"
        >
          {entries.map((entry) => {
            if (entry.kind === "delegated_answer") {
              return <DelegatedAnswerEntryRow key={entry.id} entry={entry} />;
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
                  <span className="min-w-0 flex-1 text-fg">{entry.summary}</span>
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
                    <span className="font-mono text-label text-fg-subtle">{entry.addedLine}</span>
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
