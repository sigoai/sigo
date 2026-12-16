import { toChatEntries } from "@sigo/conversations/headless";

import { HighlightedToolLines } from "../../features/conversations/chat-tool-lines.tsx";
import { MarkdownContent } from "../../features/files/markdown-preview.tsx";
import {
  ChatBackgroundStartRow,
  ChatTaskBoard,
  ChatThread,
  ChatToolGroup,
  ChatToolLines,
  ChatToolRow,
  ChatWorkingLine,
  MessageActions,
  type ChatEntry,
  type ChatTool,
} from "../../ui/index.ts";
import type { GalleryGroup } from "../entry.ts";
import {
  GALLERY_CHAT_BLOCKS_ATTACHMENTS,
  GALLERY_CHAT_BLOCKS_BACKGROUND,
  GALLERY_CHAT_BLOCKS_MARKDOWN,
  GALLERY_CHAT_BLOCKS_NOTICES,
  GALLERY_CHAT_BLOCKS_SUBAGENT,
  GALLERY_CHAT_BLOCKS_DETAILED,
  GALLERY_CHAT_BLOCKS_TURN,
  GALLERY_CHAT_COMPOSER,
  GALLERY_CHAT_ENTRIES,
  GALLERY_CHAT_TOOL_ENTRIES,
  GALLERY_REQUEST,
  GALLERY_REQUEST_OPTIONS,
  GALLERY_CHAT_CHANGES,
  GALLERY_CHAT_RUN_CALLS,
} from "../fixtures.ts";
import { GalleryState } from "../gallery-frame.tsx";
import { BACKGROUND_AGENTS } from "./chat-background.tsx";

// Chat view (SIGO-142): ChatThread and its board states, drawn from transcript entries through the Chat view's own mapping.

const noop = () => undefined;
const copied = () => true;

/** Agent Markdown as the pane draws it, so the Gallery shows lists and code as Chat does. */
export function galleryMarkdown(text: string) {
  return <MarkdownContent path="" text={text} variant="chat" onCopyCode={copied} />;
}

export const REQUEST_MODES = [
  { mode: "keys", options: undefined },
  { mode: "options", options: GALLERY_REQUEST_OPTIONS },
] as const;

function ChatThreadGallery() {
  return (
    <>
      {REQUEST_MODES.map(({ mode, options }) => (
        <GalleryState key={mode} title="Desk chat view" code={`requestMode=${mode}`}>
          <div className="h-155 w-160 overflow-hidden rounded-card border border-line">
            <ChatThread
              renderMarkdown={galleryMarkdown}
              entries={GALLERY_CHAT_ENTRIES}
              request={{ ...GALLERY_REQUEST, options }}
              composer={GALLERY_CHAT_COMPOSER}
              onSend={noop}
              onKey={noop}
              onTerminal={noop}
            />
          </div>
        </GalleryState>
      ))}
      <GalleryState title="Messages and composer without request" code="request=undefined">
        <div className="h-100 w-160 overflow-hidden rounded-card border border-line">
          <ChatThread
            renderMarkdown={galleryMarkdown}
            entries={GALLERY_CHAT_ENTRIES}
            composer={GALLERY_CHAT_COMPOSER}
            onSend={noop}
            onKey={noop}
            onTerminal={noop}
          />
        </div>
      </GalleryState>
      <GalleryState
        title="Agent working: the turn's text, then the live row at the end of the stream"
        code="activity=collapsed"
      >
        <div className="h-100 w-160 overflow-hidden rounded-card border border-line">
          <ChatThread
            renderMarkdown={galleryMarkdown}
            entries={GALLERY_CHAT_ENTRIES}
            activity={{ step: "Editing request-card.tsx", detail: "1m 02s" }}
            composer={GALLERY_CHAT_COMPOSER}
            onSend={noop}
            onKey={noop}
            onTerminal={noop}
          />
        </div>
      </GalleryState>
    </>
  );
}

// ChatToolRow board states (decision 0088), drawn from transcript entries through the Chat view's own mapping.
const CHAT_TOOL_STATES = [
  ["command", "done", false],
  ["file", "done", false],
  ["thinking", "done", false],
  ["edit", "done", false],
  ["search", "done", false],
  ["other", "done", false],
  ["commandRunning", "running", false],
  ["commandFailed", "failed", false],
  ["commandInterrupted", "interrupted", false],
  ["command", "done", true],
  ["file", "done", true],
  ["edit", "done", true],
  ["search", "done", true],
  ["thinking", "done", true],
  ["other", "done", true],
  ["commandFailed", "failed", true],
] as const;

function ChatToolRowGallery() {
  return CHAT_TOOL_STATES.map(([fixture, status, expanded]) => {
    const kind = fixture.startsWith("command") ? "command" : fixture;
    // Detailed, so a thinking block keeps its row (Normal leaves thinking out, decision 0150); each state sets its own
    // `expanded` below.
    const chat = toChatEntries(GALLERY_CHAT_TOOL_ENTRIES[fixture], {
      live: true,
      view: "detailed",
    });
    const tool = chat[0]?.kind === "tools" ? chat[0].tools[0] : undefined;
    const code = `kind=${kind} status=${status} expanded=${String(expanded)}`;
    return (
      <GalleryState key={code} title="Chat tool row" code={code}>
        <div className="h-90 w-160 overflow-hidden rounded-card border border-line bg-surface-card px-5 py-4 text-body leading-5">
          {tool && (
            <ChatToolRow
              tool={{ ...tool, defaultExpanded: expanded }}
              renderLines={(lines, path) => <HighlightedToolLines lines={lines} path={path} />}
            />
          )}
        </div>
      </GalleryState>
    );
  });
}

/** The ChatToolGroup board's calls; the last one runs, failed or finished with the board's `state`. */
function galleryChatToolGroup(state: "done" | "running" | "failed"): ChatTool[] {
  const last: ChatTool =
    state === "running"
      ? { id: "py", kind: "command", label: "python3 - <<'PY'", status: "running" }
      : state === "failed"
        ? {
            id: "py",
            kind: "command",
            label: "python3 - <<'PY'",
            summary: "Exit 1 · KeyError: data-grid",
            status: "failed",
          }
        : {
            id: "py",
            kind: "command",
            label: "python3 - <<'PY'",
            summary: "<main><header><nav>…",
            status: "done",
          };
  return [
    {
      id: "ls",
      kind: "command",
      label: "ls -la docs/design/",
      summary: '1370: "title": "Leads · user menu"',
      status: "done",
    },
    {
      id: "think",
      kind: "thinking",
      label: "Thinking",
      thoughts: ["The admin boards share one sync script; check it before writing another."],
    },
    {
      id: "read",
      kind: "file",
      label: "Read",
      summary: "docs/design/admin-sync.dc.html · 412 lines",
      status: "done",
    },
    {
      id: "grep",
      kind: "command",
      label: 'grep -l "owner" *.dc.html',
      summary: "admin-sync.dc.html",
      status: "done",
    },
    last,
  ];
}

// ChatToolGroup board states (decision 0101), at its 640 x 360 preview.
const CHAT_TOOL_GROUP_STATES = [
  ["done", false],
  ["running", false],
  ["failed", false],
  ["done", true],
  ["running", true],
  ["failed", true],
] as const;

function ChatToolGroupGallery() {
  return CHAT_TOOL_GROUP_STATES.map(([state, expanded]) => {
    const code = `state=${state} expanded=${String(expanded)}`;
    return (
      <GalleryState key={code} title="Chat tool group" code={code}>
        <div className="h-90 w-160 overflow-hidden rounded-card border border-line bg-surface-card px-5 py-4 text-body leading-5">
          <ChatToolGroup tools={galleryChatToolGroup(state)} defaultExpanded={expanded} />
        </div>
      </GalleryState>
    );
  });
}

function ChatThreadStatesGallery() {
  return (
    <>
      {CHAT_STATUSES.map(({ status, detail }) => (
        <GalleryState key={status} title="Desk chat view" code={`status=${status}`}>
          <div className="h-155 w-160 overflow-hidden rounded-card border border-line">
            <ChatThread
              renderMarkdown={galleryMarkdown}
              entries={[]}
              status={status}
              statusDetail={detail}
              // The board's terminal: Claude Code in its worktree.
              agent="claude"
              where={{ folder: "~/Documents/GitHub/sigo", branch: "feat/sigo-13" }}
              composer={{ ...GALLERY_CHAT_COMPOSER, agentName: "Claude Code" }}
              onRetry={noop}
              onSend={noop}
              onKey={noop}
              onTerminal={noop}
            />
          </div>
        </GalleryState>
      ))}
      <GalleryState title="Earlier messages on their way" code="loadingOlder=true">
        <div className="h-155 w-160 overflow-hidden rounded-card border border-line">
          <ChatThread
            renderMarkdown={galleryMarkdown}
            entries={GALLERY_CHAT_ENTRIES.slice(0, 3)}
            loadingOlder
            onSend={noop}
            onKey={noop}
            onTerminal={noop}
          />
        </div>
      </GalleryState>
    </>
  );
}

// ChatThread board `plan` states (decision 0117), with the board's four tasks: `done` of them finished, the next one in
// progress while the turn runs.
const PLAN_TASKS = [
  "Merge SIGO-19 to SIGO-22 into the integration branch",
  "Run the Standards and Spec reviews",
  "Run pnpm check",
  "Tick SIGO-13 acceptance in the issue tracker",
];

function galleryPlan(done: number, running: boolean): ChatEntry {
  const tasks = PLAN_TASKS.map((text, index) => ({
    key: String(index + 1),
    text,
    status:
      index < done
        ? ("completed" as const)
        : index === done && running
          ? ("in_progress" as const)
          : ("pending" as const),
  }));
  return {
    kind: "plan",
    id: "plan",
    label: running
      ? `Tasks ${done}/${tasks.length}`
      : done === tasks.length
        ? `Completed ${done} tasks`
        : `Completed ${done} of ${tasks.length} tasks`,
    ...(running && { running: true, current: PLAN_TASKS[done] }),
    tasks,
  };
}

/** Sent while the agent works, before its transcript records it (decision 0117). */
const QUEUED: ChatEntry = {
  kind: "user",
  id: "queued",
  text: "Also add a CHANGELOG entry when you're done.",
  queued: true,
};

const PLAN_STATES = [
  {
    plan: "open",
    entries: [...GALLERY_CHAT_ENTRIES, QUEUED, galleryPlan(1, true)],
    request: undefined,
  },
  {
    plan: "folded",
    entries: [...GALLERY_CHAT_ENTRIES, galleryPlan(3, true)],
    request: { ...GALLERY_REQUEST, options: GALLERY_REQUEST_OPTIONS },
  },
  {
    plan: "done",
    // The plan row sits before the turn's answer, the changes after it.
    entries: [
      ...GALLERY_CHAT_ENTRIES.slice(0, -1),
      galleryPlan(4, false),
      ...GALLERY_CHAT_ENTRIES.slice(-1),
      GALLERY_CHAT_CHANGES,
    ],
    request: undefined,
  },
] as const;

// ChatThread board `activity` (decisions 0119, 0120, 0150): the live row alone, then open to the run's calls so far,
// one row each; the background subagents it started are one row each too (decision 0136).
function ChatWorkingLineGallery() {
  return (["collapsed", "agents"] as const).map((activity) => (
    <GalleryState key={activity} title="Live row" code={`activity=${activity}`}>
      <div className="w-160 bg-surface-card px-5 py-3">
        <ChatWorkingLine
          step="Thinking"
          detail={activity === "agents" ? "8m 40s" : "1m 02s"}
          agents={activity === "agents" ? 2 : 4}
          defaultOpen={activity === "agents"}
        >
          {GALLERY_CHAT_RUN_CALLS.map((tool) => (
            <ChatToolRow key={tool.id} tool={tool} />
          ))}
          {BACKGROUND_AGENTS.map((agent) => (
            <ChatBackgroundStartRow key={agent.task} agent={agent} />
          ))}
        </ChatWorkingLine>
      </div>
    </GalleryState>
  ));
}

function ChatTaskBoardGallery() {
  return PLAN_STATES.map(({ plan, entries, request }) => (
    <GalleryState key={plan} title="Task board" code={`plan=${plan}`}>
      <div className="h-155 w-160 overflow-hidden rounded-card border border-line">
        <ChatThread
          renderMarkdown={galleryMarkdown}
          entries={entries}
          request={request}
          activity={plan === "open" ? { step: "Running the reviews", detail: "1m 02s" } : undefined}
          composer={GALLERY_CHAT_COMPOSER}
          onSend={noop}
          onKey={noop}
          onTerminal={noop}
        />
      </div>
    </GalleryState>
  ));
}

// Decision 0091 states, with the board's unavailable reason.
const CHAT_STATUSES = [
  { status: "loading", detail: undefined },
  { status: "notStarted", detail: undefined },
  {
    status: "unavailable",
    detail:
      "Claude Code 2.3.0 is newer than this version of Sigo supports. The terminal view still works.",
  },
  { status: "error", detail: undefined },
] as const;

// ChatBlocks board (decision 0089), sized to its 640 x 580 preview, with Markdown drawn by the real Chat renderer.
const CHAT_BLOCKS = [
  { block: "markdown", entries: GALLERY_CHAT_BLOCKS_MARKDOWN },
  { block: "attachments", entries: GALLERY_CHAT_BLOCKS_ATTACHMENTS },
  { block: "notices", entries: GALLERY_CHAT_BLOCKS_NOTICES },
  { block: "subagent", entries: GALLERY_CHAT_BLOCKS_SUBAGENT },
  { block: "background", entries: GALLERY_CHAT_BLOCKS_BACKGROUND },
  { block: "turn", entries: GALLERY_CHAT_BLOCKS_TURN },
  { block: "detailed", entries: GALLERY_CHAT_BLOCKS_DETAILED },
] as const;

function ChatBlocksGallery() {
  return CHAT_BLOCKS.map(({ block, entries }) => (
    <GalleryState key={block} title="Chat blocks" code={`block=${block}`}>
      {/* The board draws message actions as hovered; show them so the snapshot and axe cover them. */}
      <div className="h-145 w-160 overflow-hidden rounded-card border border-line [&_[data-slot=message-actions]]:opacity-100">
        <ChatThread
          renderMarkdown={galleryMarkdown}
          entries={entries}
          onCopy={block === "turn" || block === "detailed" ? copied : undefined}
          onOpenFile={block === "attachments" ? noop : undefined}
          renderImage={(path) => <GalleryScreenshot wide={path.endsWith("2.png")} />}
          onKey={noop}
          onTerminal={noop}
        />
      </div>
    </GalleryState>
  ));
}

/** A sent image as the ChatBlocks board draws it: a screenshot of a page in outline. */

/** A sent image as the ChatBlocks board draws it: a screenshot of a page in outline. */
function GalleryScreenshot({ wide }: { wide: boolean }) {
  return (
    <svg viewBox="0 0 152 96" aria-hidden="true" className="block size-full bg-surface-ground">
      <rect x="10" y="12" width="132" height="12" rx="4" fill="var(--fill-strong)" />
      <rect x="10" y="32" width={wide ? 110 : 96} height="8" rx="3" fill="var(--fill-regular)" />
      <rect x="10" y="46" width={wide ? 58 : 70} height="8" rx="3" fill="var(--fill-regular)" />
      <rect x="10" y="62" width="132" height="22" rx="6" fill="var(--fill-faint)" />
    </svg>
  );
}

export const chatStreamEntries = {
  "chat-thread": { covers: [ChatThread], render: ChatThreadGallery },
  "chat-thread-states": { covers: [ChatThread], render: ChatThreadStatesGallery },
  // Its answers carry the hover Copy row (decision 0148).
  "chat-blocks": { covers: [ChatThread, MessageActions], render: ChatBlocksGallery },
  "chat-tool-row": { covers: [ChatToolRow, ChatToolLines], render: ChatToolRowGallery },
  "chat-tool-group": { covers: [ChatToolGroup], render: ChatToolGroupGallery },
  "chat-task-board": { covers: [ChatTaskBoard], render: ChatTaskBoardGallery },
  "chat-working-line": { covers: [ChatWorkingLine], render: ChatWorkingLineGallery },
} satisfies GalleryGroup;
