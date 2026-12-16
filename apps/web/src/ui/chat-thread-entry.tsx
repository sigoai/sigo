import type { ChatEntry } from "@sigo/conversations/headless";
import { ChevronRight } from "lucide-react";
import { Fragment, useState } from "react";

import { ChatBackgroundStartRow } from "./chat-background-strip.tsx";
import { ChatChangesRow } from "./chat-changes-row.tsx";
import { ChatPlanRow } from "./chat-plan-row.tsx";
import { ChatSubagentGroup, chatNoticeAnchor } from "./chat-subagent-group.tsx";
import { MessageActions, UserMessage } from "./chat-thread-message.tsx";
import type { EntryRenderers } from "./chat-thread-types.ts";
import { ChatToolGroup } from "./chat-tool-group.tsx";
import { ChatToolRow } from "./chat-tool-row.tsx";
import { cn } from "./lib/utils.ts";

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

/**
 * A notice and a command's line (decision 0151): plain words of the reply, 14/20 in fg-muted. One that follows another
 * sits 6px under it instead of the stream's 16px.
 */
const NOTICE_CLASS = "group/notice [[data-chat-notice]+&]:-mt-2.5";
const NOTICE_LINE_CLASS = "flex flex-wrap items-baseline gap-x-1.5 text-body-lg text-fg-muted";

type NoticePart = { text: string; className?: string | undefined };

/** A notice's parts with fg-subtle dots between them, then its time, which shows on hover (decision 0151). */
function NoticeLine({ parts, time }: { parts: readonly NoticePart[]; time: string | undefined }) {
  return (
    <div role="note" className={NOTICE_LINE_CLASS}>
      {parts.map((part, index) => (
        // oxlint-disable-next-line react/no-array-index-key -- A notice's parts are a fixed snapshot of one record.
        <Fragment key={index}>
          {/* The spaces keep the text "a · b" when read or copied; the flex gap draws the space. */}
          {index > 0 && <span className="text-fg-subtle">{" · "}</span>}
          <span className={cn("min-w-0 break-words", part.className)}>{part.text}</span>
        </Fragment>
      ))}
      {time && (
        <span className="text-caption text-fg-subtle opacity-0 transition-opacity group-hover/notice:opacity-100">
          {time}
        </span>
      )}
    </div>
  );
}

/** Lines of a command's output shown before it folds (decision 0150). */
const OUTPUT_LINES = 8;

/** ChatBlocks command line (decisions 0150, 0151): the command as typed in monospace, then everything it printed. */
function CommandRow({ entry }: { entry: Extract<ChatEntry, { kind: "command" }> }) {
  const [expanded, setExpanded] = useState(false);
  const lines = entry.output?.split("\n") ?? [];
  const folds = lines.length > OUTPUT_LINES;
  // One line of output reads after the command; more goes in the block under it, flush with the line (board ChatBlocks).
  const block = lines.length > 1;
  return (
    <div data-chat-notice="" className={cn(NOTICE_CLASS, "flex flex-col gap-1.5")}>
      <NoticeLine
        parts={[
          { text: entry.command, className: "font-mono text-body" },
          ...(!block && entry.output ? [{ text: entry.output }] : []),
        ]}
        time={entry.time}
      />
      {block && (
        <pre className="m-0 rounded-row bg-fill-faint px-3 py-2 font-mono text-body-sm whitespace-pre-wrap text-fg-muted">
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

/**
 * ChatBlocks notice (decisions 0150, 0151): what happened as plain words, the hook's command in monospace, then what
 * it adds. Only a failure's name is danger.
 */
function NoticeRow({ entry }: { entry: Extract<ChatEntry, { kind: "notice" }> }) {
  const failed = entry.tone === "failed" || entry.tone === "blocked";
  const line = (
    <NoticeLine
      parts={[
        { text: entry.text, className: failed ? "text-danger" : undefined },
        ...(entry.command ? [{ text: entry.command, className: "font-mono text-body" }] : []),
        ...(entry.detail?.split(" · ").map((text) => ({ text })) ?? []),
      ]}
      time={entry.time}
    />
  );
  // A subagent's finish holds its result, so its group can point down to it (board ChatBlocks `background`).
  return (
    <section
      data-chat-notice=""
      {...(entry.preview && { id: chatNoticeAnchor(entry.id), "aria-label": entry.text })}
      className={cn(NOTICE_CLASS, "flex flex-col gap-0.5")}
    >
      {line}
      {entry.preview && (
        <p className="m-0 line-clamp-2 text-label text-fg-muted">{entry.preview}</p>
      )}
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
