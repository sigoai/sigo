import type { ChatEntry } from "@sigo/conversations/headless";
import {
  Ban,
  ChevronRight,
  CircleCheck,
  CircleStop,
  Slash,
  SquareTerminal,
  TriangleAlert,
  Zap,
} from "lucide-react";
import { useState } from "react";

import { ChatBackgroundStartRow } from "./chat-background-strip.tsx";
import { ChatChangesRow } from "./chat-changes-row.tsx";
import { ChatPlanRow } from "./chat-plan-row.tsx";
import { ChatSubagentGroup, chatNoticeAnchor } from "./chat-subagent-group.tsx";
import { MessageActions, UserMessage } from "./chat-thread-message.tsx";
import type { EntryRenderers } from "./chat-thread-types.ts";
import { ChatToolGroup } from "./chat-tool-group.tsx";
import { ChatToolRow } from "./chat-tool-row.tsx";
import { cn } from "./lib/utils.ts";
import { statusTone } from "./status-badge.tsx";

export function ChatEntryView({
  entry,
  renderMarkdown,
  renderToolLines,
  onOpenFile,
  onCopy,
  renderImage,
  onUndo,
}: { entry: ChatEntry } & EntryRenderers) {
  switch (entry.kind) {
    case "separator":
      return (
        <div
          role="separator"
          aria-label={entry.label}
          className="flex items-center gap-2.5 text-caption text-fg-subtle"
        >
          <span className="h-px flex-1 bg-line-hair" />
          <span>{entry.time ? `${entry.label} · ${entry.time}` : entry.label}</span>
          <span className="h-px flex-1 bg-line-hair" />
        </div>
      );
    case "user":
      return (
        <UserMessage
          entry={entry}
          onOpenFile={onOpenFile}
          onCopy={onCopy}
          renderImage={renderImage}
        />
      );
    case "agent":
      return (
        <p className="m-0 text-fg">
          {entry.spans.map((span, index) =>
            typeof span === "string" ? (
              span
            ) : (
              <code
                // Spans lack stable ids: an entire message is appended chunk by chunk (decision 0033) with no middle insertions, so order is identity.
                // oxlint-disable-next-line react/no-array-index-key -- spans are appended in order, so index is identity
                key={index}
                className="rounded-inner bg-fill-regular px-1.5 py-px font-mono text-body text-accent"
              >
                {span.code}
              </code>
            ),
          )}
        </p>
      );
    case "markdown":
      return !entry.answer ? (
        <MarkdownBlock text={entry.text} renderMarkdown={renderMarkdown} />
      ) : (
        <div className="group flex flex-col gap-1">
          <MarkdownBlock text={entry.text} renderMarkdown={renderMarkdown} />
          <MessageActions
            text={entry.text}
            // The turn's last message says how long it took: `09:46 · Worked 4m 12s` (decision 0150).
            time={[entry.time, entry.worked].filter(Boolean).join(" · ") || undefined}
            onCopy={onCopy}
            side="start"
          />
        </div>
      );
    case "compaction":
      return <CompactionBoundary entry={entry} renderMarkdown={renderMarkdown} />;
    case "notice":
      // A background task's "completed" notice draws nothing on web (decision 0136): the strip shows the finish and the
      // agent's next answer reports it. Failures, stops and monitor events keep their row.
      return entry.tone === "done" ? null : <NoticeRow entry={entry} />;
    case "subagent":
      // A background subagent's progress is in the strip; the stream keeps where it started (decision 0136).
      return entry.agent.background ? (
        <ChatBackgroundStartRow agent={entry.agent} />
      ) : (
        <ChatSubagentGroup id={entry.id} agent={entry.agent} />
      );
    case "command":
      return <CommandRow entry={entry} />;
    case "tools":
      // The display layer says when a run is one line (decisions 0101, 0150); otherwise each call is its own row.
      return entry.fold ? (
        <ChatToolGroup tools={entry.tools} renderLines={renderToolLines} onOpen={onOpenFile} />
      ) : (
        <div className="flex flex-col gap-0.5">
          {entry.tools.map((tool) => (
            <ChatToolRow
              key={tool.id}
              tool={tool}
              renderLines={renderToolLines}
              onOpen={onOpenFile}
            />
          ))}
        </div>
      );
    case "plan":
      return <ChatPlanRow entry={entry} />;
    case "changes":
      return <ChatChangesRow entry={entry} onOpenFile={onOpenFile} onUndo={onUndo} />;
    case "checklist":
      return (
        <div className="flex flex-col gap-1.5">
          <p className="m-0 text-fg">{entry.title}</p>
          <ul className="m-0 flex list-none flex-col gap-0.5 p-0 text-label">
            {entry.items.map((item) => (
              <li key={item.id} className="flex items-center gap-2">
                <span aria-hidden="true" className="size-1.5 rounded-capsule bg-status-done" />
                <span className="w-16 font-mono text-fg-muted">{item.id}</span>
                <span className="text-fg-muted">{item.label}</span>
              </li>
            ))}
          </ul>
        </div>
      );
  }
}

const NOTE_ROW_CLASS = "flex min-h-7 items-center gap-2 px-2 text-label text-fg-subtle";

/** Lines of a command's output shown before it folds (decision 0150). */
const OUTPUT_LINES = 8;

/** ChatBlocks command row (decisions 0089, 0150): the command as typed in monospace, then everything it printed. */
function CommandRow({ entry }: { entry: Extract<ChatEntry, { kind: "command" }> }) {
  const [expanded, setExpanded] = useState(false);
  const Icon = entry.command.startsWith("!") ? SquareTerminal : Slash;
  const lines = entry.output?.split("\n") ?? [];
  const folds = lines.length > OUTPUT_LINES;
  // One line of output reads after the command; more goes in the block under it (board ChatBlocks).
  const block = lines.length > 1;
  return (
    <div className="flex flex-col gap-0.5">
      <div role="note" className={NOTE_ROW_CLASS}>
        <Icon aria-hidden="true" strokeWidth={1.6} className="size-3.25 flex-none" />
        <span className="min-w-0 flex-1 break-words">
          <span className="font-mono text-fg-muted">{entry.command}</span>
          {!block && entry.output && ` · ${entry.output}`}
        </span>
        {entry.time && <span className="flex-none">{entry.time}</span>}
      </div>
      {block && (
        <pre className="m-0 ml-7.25 rounded-row bg-fill-faint px-3 py-2 font-mono text-body-sm whitespace-pre-wrap text-fg-muted">
          {folds && !expanded ? lines.slice(0, OUTPUT_LINES).join("\n") : entry.output}
          {folds && (
            <button
              type="button"
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
              className="mt-1 flex cursor-pointer items-center gap-1 rounded-inner border-0 bg-transparent p-0 font-sans text-fg-subtle hover:text-fg-muted focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none"
            >
              {expanded ? "Show less" : `Show all ${lines.length} lines`}
            </button>
          )}
        </pre>
      )}
    </div>
  );
}

/** ChatBlocks notice row (decisions 0089, 0150): what happened, how it ended on the icon, and when. */
function NoticeRow({ entry }: { entry: Extract<ChatEntry, { kind: "notice" }> }) {
  const Icon = {
    done: CircleCheck,
    failed: TriangleAlert,
    stopped: CircleStop,
    hook: Zap,
    blocked: Ban,
  }[entry.tone];
  // A finish reads in fg, a stop in the row's fg-subtle, everything else in fg-muted (board ChatBlocks).
  const title =
    entry.tone === "done" ? "text-fg" : entry.tone === "stopped" ? undefined : "text-fg-muted";
  const row = (
    <div role="note" className={NOTE_ROW_CLASS}>
      <Icon
        aria-hidden="true"
        strokeWidth={1.6}
        className={cn(
          "size-3.25 flex-none",
          entry.tone === "done" && statusTone("done"),
          (entry.tone === "failed" || entry.tone === "blocked") && "text-danger",
        )}
      />
      <span className="min-w-0 flex-1">
        <span className={title}>{entry.text}</span>
        {entry.detail && ` · ${entry.detail}`}
      </span>
      {entry.time && <span className="flex-none">{entry.time}</span>}
    </div>
  );
  if (!entry.preview) return row;
  // A subagent's finish holds its result, so its group can point down to it (board ChatBlocks `background`).
  return (
    <section
      id={chatNoticeAnchor(entry.id)}
      aria-label={entry.text}
      className="flex flex-col gap-0.5"
    >
      {row}
      <p className="m-0 mr-2 ml-7.25 line-clamp-2 text-label text-fg-muted">{entry.preview}</p>
    </section>
  );
}

function MarkdownBlock({
  text,
  renderMarkdown,
}: {
  text: string;
  renderMarkdown: EntryRenderers["renderMarkdown"];
}) {
  return renderMarkdown ? (
    <div className="min-w-0">{renderMarkdown(text)}</div>
  ) : (
    <p className="m-0 whitespace-pre-wrap">{text}</p>
  );
}

function CompactionBoundary({
  entry,
  renderMarkdown,
}: {
  entry: Extract<ChatEntry, { kind: "compaction" }>;
  renderMarkdown: EntryRenderers["renderMarkdown"];
}) {
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="flex flex-col gap-2">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
        className="flex w-full cursor-pointer items-center gap-2.5 rounded-row border-0 bg-transparent p-0 text-caption text-fg-subtle focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none"
      >
        <span aria-hidden="true" className="h-px flex-1 bg-line-hair" />
        <span className="flex items-center gap-1">
          {[
            "Context compacted",
            entry.tokens && `from ${compactTokens(entry.tokens)} tokens`,
            entry.time,
          ]
            .filter(Boolean)
            .join(" · ")}
          <ChevronRight
            aria-hidden="true"
            strokeWidth={2}
            className={cn("size-2.25", expanded && "rotate-90")}
          />
        </span>
        <span aria-hidden="true" className="h-px flex-1 bg-line-hair" />
      </button>
      {expanded && (
        <section
          aria-label="Summary kept after compaction"
          className="rounded-row bg-fill-faint px-3 py-2 text-body-sm text-fg-muted"
        >
          <MarkdownBlock text={entry.text} renderMarkdown={renderMarkdown} />
        </section>
      )}
    </div>
  );
}

/** A context size as the compaction divider says it: `120k`, `1.2M` (decision 0150). */
function compactTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${Number((tokens / 1_000_000).toFixed(1))}M`;
  return tokens >= 1000 ? `${Math.round(tokens / 1000)}k` : String(tokens);
}
