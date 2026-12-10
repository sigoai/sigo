import { ChevronRight, Workflow } from "lucide-react";
import { useState } from "react";

import { cn } from "./lib/utils.ts";
import { statusTone } from "./status-badge.tsx";

// A subagent in the Chat stream (decision 0089, board ChatBlocks `subagent` / `background`): one group on fill-faint
// with its type, task, tool count, time and status; running shows its latest action, expanded shows its tools and
// result.

type ChatSubagentStatus = "running" | "done" | "failed" | "interrupted";

/** One tool the subagent used, as a nested line: what it is and its one-line result. */
interface ChatSubagentTool {
  id: string;
  label: string;
  summary: string;
  status: ChatSubagentStatus;
  /** The label is a command line. */
  mono?: boolean | undefined;
}

interface ChatSubagent {
  /** The kind of subagent, such as `Explore`. */
  type: string;
  task: string;
  /** Tool count and time, with `Background ·` in front for a background subagent. */
  meta: string;
  status: ChatSubagentStatus;
  background?: boolean | undefined;
  /** While it runs: its latest action, a verb and what it acts on. */
  activity?: { verb: string; subject: string } | undefined;
  /** A background subagent's finish: when, and the id of the notice that holds its result. */
  finished?: { time?: string | undefined; notice: string } | undefined;
  tools: readonly ChatSubagentTool[];
  result?: string | undefined;
  defaultExpanded?: boolean | undefined;
}

/** Nested tools shown before `N more tools` (decision 0089). */
const NESTED_SHOWN = 3;

const STATUS_TEXT: Record<ChatSubagentStatus, string> = {
  running: "running",
  done: "done",
  failed: "failed",
  interrupted: "interrupted",
};

/** Id of the element holding a finish notice, so a background group can point down to it. */
function chatNoticeAnchor(id: string): string {
  return `chat-notice-${id}`;
}

function Dot({ status, small }: { status: ChatSubagentStatus; small?: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex-none rounded-capsule bg-current",
        small ? "size-1.25" : "size-1.5",
        status === "running" && statusTone("active"),
        status === "done" && statusTone("done"),
        status === "failed" && "text-danger",
        status === "interrupted" && statusTone("idle"),
      )}
    />
  );
}

function ChatSubagentGroup({ agent }: { agent: ChatSubagent }) {
  const [expanded, setExpanded] = useState(agent.defaultExpanded ?? false);
  const [all, setAll] = useState(false);
  const expandable = agent.tools.length > 0 || agent.result !== undefined;
  const tools = all ? agent.tools : agent.tools.slice(0, NESTED_SHOWN);
  const hidden = agent.tools.length - tools.length;
  const label = `${agent.background ? "Background subagent" : "Subagent"} ${agent.type}, ${STATUS_TEXT[agent.status]}`;
  return (
    <section
      aria-label={label}
      className="rounded-row bg-fill-faint shadow-[inset_0_0_0_0.5px_var(--line-hair)]"
    >
      <button
        type="button"
        aria-expanded={expandable ? expanded : undefined}
        disabled={!expandable}
        onClick={() => setExpanded(!expanded)}
        className="flex h-8 w-full cursor-pointer items-center gap-2 rounded-row border-0 bg-transparent pr-2.5 pl-2 text-left text-label text-fg-muted focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none disabled:cursor-default"
      >
        <ChevronRight
          aria-hidden="true"
          strokeWidth={2}
          className={cn(
            "size-2.5 flex-none text-fg-subtle",
            expanded && "rotate-90",
            !expandable && "invisible",
          )}
        />
        <Workflow aria-hidden="true" strokeWidth={1.4} className="size-3.25 flex-none" />
        <span className="flex-none font-medium text-fg">{agent.type}</span>
        <span className="min-w-0 flex-1 truncate text-fg-subtle">{agent.task}</span>
        <span className="flex-none text-fg-subtle tabular-nums">{agent.meta}</span>
        <Dot status={agent.status} />
      </button>
      {!expanded && agent.activity && (
        <p className="m-0 truncate pr-2.5 pb-1.5 pl-11.75 text-caption text-fg-subtle">
          {agent.activity.verb} <span className="font-mono">{agent.activity.subject}</span>
        </p>
      )}
      {!expanded && agent.finished && (
        <p className="m-0 truncate pr-2.5 pb-1.5 pl-11.75 text-caption text-fg-subtle">
          {agent.finished.time ? `Finished at ${agent.finished.time} · ` : "Finished · "}
          <ResultLink notice={agent.finished.notice} />
        </p>
      )}
      {expanded && tools.length > 0 && (
        <div className="mr-2.5 ml-6.5 flex flex-col pl-2 shadow-[inset_1px_0_0_var(--line-hair)]">
          {tools.map((tool) => (
            <div key={tool.id} className="flex h-6 items-center gap-2 text-label text-fg-muted">
              <span
                className={cn("max-w-1/2 flex-none truncate text-fg", tool.mono && "font-mono")}
              >
                {tool.label}
              </span>
              <span className="min-w-0 flex-1 truncate text-fg-subtle">{tool.summary}</span>
              <Dot status={tool.status} small />
              <span className="sr-only">{STATUS_TEXT[tool.status]}</span>
            </div>
          ))}
          {hidden > 0 && (
            <button
              type="button"
              onClick={() => setAll(true)}
              className="h-6 cursor-pointer self-start border-0 bg-transparent p-0 text-caption font-medium text-accent focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none"
            >
              {`${hidden} more ${hidden === 1 ? "tool" : "tools"}`}
            </button>
          )}
        </div>
      )}
      {expanded && agent.result !== undefined && (
        <div className="mt-1 mr-2.5 mb-2.5 ml-6.5 flex flex-col gap-0.5">
          <span className="text-caption text-fg-subtle">Result</span>
          <p className="m-0 text-label whitespace-pre-wrap text-fg-muted">{agent.result}</p>
        </div>
      )}
    </section>
  );
}

/** "Result below": scrolls to the finish notice of this conversation, which holds the result. */
function ResultLink({ notice }: { notice: string }) {
  return (
    <button
      type="button"
      onClick={(event) => {
        // Look within this thread: the same conversation can be open in another pane.
        const thread = event.currentTarget.closest("[data-slot=chat-thread]") ?? document;
        thread
          .querySelector(`#${CSS.escape(chatNoticeAnchor(notice))}`)
          ?.scrollIntoView({ block: "center" });
      }}
      className="cursor-pointer border-0 bg-transparent p-0 text-caption text-accent focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none"
    >
      Result below
    </button>
  );
}

export { ChatSubagentGroup, chatNoticeAnchor };
export type { ChatSubagent, ChatSubagentStatus, ChatSubagentTool };
