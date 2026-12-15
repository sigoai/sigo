import {
  chatBackgroundItems,
  chatBackgroundStatus as statusOf,
  shortDuration,
  useChatBackground,
  type ChatBackgroundItem,
  type ChatSubagent,
  type ChatSubagentStatus,
} from "@sigo/conversations/headless";
import { ChevronRight, X } from "lucide-react";
import { useState } from "react";

import { ChatSubagentDetail } from "./chat-subagent-group.tsx";
import {
  CHAT_TOOL_ROW_ACTION,
  CHAT_TOOL_ROW_CLASS,
  ChatRowChevron,
  ChatToolBody,
} from "./chat-tool-row.tsx";
import { INSET_GROUP_DIVIDER_CLASS } from "./lib/inset-group.ts";
import { thinScrollPointer } from "./lib/thin-scroll.ts";
import { cn } from "./lib/utils.ts";
import { Spinner } from "./spinner.tsx";
import { statusTone } from "./status-badge.tsx";

// Background work in Chat (decision 0136, board ChatThread `activity`): the strip above the composer lists the
// conversation's background subagents, commands and monitors; the stream keeps one row where a subagent started.

/** Running items from this many on fold to one summary row (decision 0136). */
const FOLD_AT = 3;

const STATUS_TEXT: Record<ChatSubagentStatus, string> = {
  running: "running",
  done: "done",
  failed: "failed",
  interrupted: "stopped",
};

/** What a strip row says: its name, description, facts and the line under it. */
function rowOf(item: ChatBackgroundItem) {
  const status = statusOf(item);
  const ended = (ms: number | undefined) =>
    ({
      running: "",
      done: ms === undefined ? "Finished" : `Finished · ${shortDuration(ms)}`,
      failed: "Failed",
      interrupted: "Stopped",
    })[status];
  if ("agent" in item) {
    const { agent } = item;
    const count = agent.toolCount ?? agent.tools.length;
    const tools = `${count} ${count === 1 ? "tool" : "tools"}`;
    return {
      name: agent.type,
      description: agent.task,
      facts:
        status === "running"
          ? [tools, agent.durationMs === undefined ? "" : shortDuration(agent.durationMs)]
              .filter(Boolean)
              .join(" · ")
          : ended(agent.durationMs),
      latest: agent.activity
        ? `${agent.activity.verb} ${agent.activity.subject}`
        : (agent.result?.split("\n")[0] ?? agent.tools.at(-1)?.label ?? ""),
      expandable: agent.tools.length > 0 || agent.result !== undefined,
    };
  }
  const { tool } = item;
  const command = tool.kind === "command";
  return {
    name: command ? "Command" : tool.label,
    description: tool.backgroundTask?.description ?? "",
    // shortcut: a running command shows no time, as Chat has no clock of its own; tick one if users ask.
    facts: ended(tool.backgroundTask?.durationMs),
    latest: tool.backgroundTask?.latest ?? tool.label,
    expandable: tool.block !== undefined,
  };
}

/**
 * Background work above the composer (decision 0136, board ChatThread `activity`): flat like the task board, one row
 * per item with its name, then its task in a lighter color, facts and a small spinner while it runs (decision 0146), its
 * latest action under it in mono. A row opens
 * to what the item did. From three running items the strip folds to one summary row; open, about three rows show and
 * the rest scroll.
 */
function ChatBackgroundStrip({
  items,
  onDismiss,
}: {
  items: readonly ChatBackgroundItem[];
  /** Takes a failed row away; it stays until then. */
  onDismiss: (id: string) => void;
}) {
  const [listOpen, setListOpen] = useState(false);
  const [openRow, setOpenRow] = useState<string>();
  const running = items.filter((item) => statusOf(item) === "running").length;
  const folded = running >= FOLD_AT;
  return (
    <section
      aria-label="Background work"
      className="mx-3 mb-2 rounded-card bg-surface-card text-body-lg leading-5.5 shadow-[inset_0_0_0_1px_var(--line-hair)]"
    >
      {folded && (
        <button
          type="button"
          aria-expanded={listOpen}
          onClick={() => setListOpen(!listOpen)}
          className="flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-card border-0 bg-transparent px-3 text-left text-fg focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none"
        >
          <span className="min-w-0 flex-1 font-medium">{`${running} running in the background`}</span>
          <Spinner className="size-3 flex-none text-fg-subtle" />
          <ChevronRight
            aria-hidden="true"
            strokeWidth={2}
            className={cn(
              "size-2.5 flex-none text-fg-subtle",
              listOpen ? "rotate-90" : "-rotate-90",
            )}
          />
        </button>
      )}
      {(!folded || listOpen) && (
        <ul
          {...(folded ? thinScrollPointer : {})}
          className={cn(
            "m-0 flex list-none flex-col p-0",
            folded && "thin-scroll max-h-44 overflow-y-auto",
          )}
        >
          {items.map((item, index) => (
            <li
              key={item.id}
              className={cn("flex-none px-3", (folded || index > 0) && INSET_GROUP_DIVIDER_CLASS)}
            >
              <BackgroundRow
                item={item}
                open={openRow === item.id}
                onOpen={() => setOpenRow(openRow === item.id ? undefined : item.id)}
                onDismiss={() => onDismiss(item.id)}
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function BackgroundRow({
  item,
  open,
  onOpen,
  onDismiss,
}: {
  item: ChatBackgroundItem;
  open: boolean;
  onOpen: () => void;
  onDismiss: () => void;
}) {
  const status = statusOf(item);
  const row = rowOf(item);
  const failed = status === "failed";
  // The row's text is its name; the spaces between its parts only separate words there, as flex layout drops them.
  return (
    <>
      <div className="flex items-start gap-1">
        <button
          type="button"
          aria-expanded={row.expandable ? open : undefined}
          onClick={onOpen}
          className="flex min-w-0 flex-1 cursor-pointer flex-col gap-0.5 border-0 bg-transparent px-0 py-2 text-left text-fg-muted focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none"
        >
          <span className="flex h-5.5 w-full items-center gap-2">
            <span className="flex-none font-medium text-fg">{row.name}</span>{" "}
            <span className="min-w-0 flex-1 truncate text-fg-subtle">{row.description}</span>{" "}
            {row.facts && (
              <span
                className={cn(
                  "flex-none text-label tabular-nums",
                  failed ? "text-danger" : "text-fg-subtle",
                )}
              >
                {row.facts}
              </span>
            )}{" "}
            {status === "running" && (
              <>
                <Spinner className="size-3 flex-none text-fg-subtle" />
                <span className="sr-only">running</span>
              </>
            )}
            {status === "done" && (
              <svg
                viewBox="0 0 16 16"
                fill="none"
                aria-hidden="true"
                className={cn("size-3 flex-none", statusTone("done"))}
              >
                <path
                  d="M3.5 8.4l3 3 6-6.6"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            )}
            {!failed && (
              <ChevronRight
                aria-hidden="true"
                strokeWidth={2}
                className={cn(
                  "size-2.5 flex-none text-fg-subtle",
                  open && "rotate-90",
                  !row.expandable && "invisible",
                )}
              />
            )}
          </span>{" "}
          {row.latest && (
            <span className="block truncate font-mono text-body-sm text-fg-subtle">
              {row.latest}
            </span>
          )}
        </button>
        {failed && (
          <button
            type="button"
            aria-label={`Dismiss ${row.name}`}
            title="Dismiss"
            onClick={onDismiss}
            className="mt-1.75 -mr-1.75 grid size-6 flex-none cursor-pointer place-items-center rounded-capsule border-0 bg-transparent p-0 text-fg-subtle hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none"
          >
            <X aria-hidden="true" strokeWidth={1.8} className="size-2.5" />
          </button>
        )}
      </div>
      {open && row.expandable && (
        <div className="flex flex-col gap-1 pb-2 text-body-lg">
          {"agent" in item ? (
            <ChatSubagentDetail agent={item.agent} />
          ) : (
            item.tool.block && (
              <ChatToolBody
                block={item.tool.block}
                failed={failed}
                renderLines={undefined}
                onOpen={undefined}
              />
            )
          )}
        </div>
      )}
    </>
  );
}

/**
 * Where a background subagent started, in the turn's calls (decision 0136): one plain tool line naming it, a spinner
 * while it runs (decision 0146). Its progress is in the strip; the line opens to what it did.
 */
function ChatBackgroundStartRow({ agent }: { agent: ChatSubagent }) {
  const [expanded, setExpanded] = useState(false);
  const expandable = agent.tools.length > 0 || agent.result !== undefined;
  const content = (
    <>
      <span className={cn("flex-none", agent.status === "failed" && "text-danger")}>
        Started in background
      </span>{" "}
      <span className="min-w-0 truncate">{`${agent.type} · ${agent.task}`}</span>
      {agent.status === "running" && <Spinner className="size-3 flex-none" />}
      {expandable && <ChatRowChevron open={expanded} />}
      <span className="sr-only">{`, ${STATUS_TEXT[agent.status]}`}</span>
    </>
  );
  return (
    <div className="flex flex-col gap-1">
      {expandable ? (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
          className={cn(CHAT_TOOL_ROW_CLASS, CHAT_TOOL_ROW_ACTION, expanded && "text-fg-muted")}
        >
          {content}
        </button>
      ) : (
        <div className={CHAT_TOOL_ROW_CLASS}>{content}</div>
      )}
      {expanded && <ChatSubagentDetail agent={agent} className="ml-3" />}
    </div>
  );
}

export { ChatBackgroundStartRow, ChatBackgroundStrip, chatBackgroundItems, useChatBackground };
export type { ChatBackgroundItem };
