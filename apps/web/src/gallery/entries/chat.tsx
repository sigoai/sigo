import { toChatEntries } from "@sigo/conversations/headless";
import type * as React from "react";

import { HighlightedToolLines } from "../../features/conversations/chat-tool-lines.tsx";
import { MarkdownContent } from "../../features/files/markdown-preview.tsx";
import {
  ChatComposer,
  ChatThread,
  ChatTaskBoard,
  ChatToolGroup,
  ChatWorkingLine,
  ChatToolLines,
  ChatToolRow,
  MessageComposer,
  RequestCard,
  type ChatEntry,
  type ChatTool,
} from "../../ui/index.ts";
import type { GalleryGroup } from "../entry.ts";
import {
  GALLERY_CHAT_BLOCKS_MARKDOWN,
  GALLERY_CHAT_BLOCKS_NOTICES,
  GALLERY_CHAT_BLOCKS_SUBAGENT,
  GALLERY_CHAT_BLOCKS_BACKGROUND,
  GALLERY_CHAT_BLOCKS_TURN,
  GALLERY_CHAT_BLOCKS_ATTACHMENTS,
  GALLERY_CHAT_COMPOSER,
  GALLERY_CHAT_ENTRIES,
  GALLERY_CHAT_TOOL_ENTRIES,
  GALLERY_REQUEST,
  GALLERY_REQUEST_OPTIONS,
  GALLERY_REQUEST_QUESTION,
} from "../fixtures.ts";
import { GalleryState } from "../gallery-frame.tsx";

// Chat view (SIGO-142): ChatThread and RequestCard requestMode=keys / options, sized to board preview.

const noop = () => undefined;

const REQUEST_MODES = [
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
    // Live, so the turn keeps its tool row instead of folding it into `Worked for` (decision 0102).
    const chat = toChatEntries(GALLERY_CHAT_TOOL_ENTRIES[fixture], true);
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
              entries={[]}
              status={status}
              statusDetail={detail}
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

/** What the board's finished turn changed (decision 0117). */
const CHANGES: ChatEntry = {
  kind: "changes",
  id: "changes",
  files: [
    { path: "apps/web/src/ui/request-card.tsx", added: 14, removed: 3 },
    { path: "docs/design/manifest.json", added: 4, removed: 1 },
  ],
  added: 18,
  removed: 4,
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
      CHANGES,
    ],
    request: undefined,
  },
] as const;

// ChatThread board `activity` (decisions 0119, 0120): the live row alone, then open to the turn's calls so far.
function ChatWorkingLineGallery() {
  return (["collapsed", "agents"] as const).map((activity) => (
    <GalleryState key={activity} title="Live row" code={`activity=${activity}`}>
      <div className="w-160 bg-surface-card px-5 py-3">
        <ChatWorkingLine
          step="Running the Standards and Spec reviews"
          detail="1m 02s"
          agents={2}
          defaultOpen={activity === "agents"}
        >
          <ChatToolGroup tools={galleryChatToolGroup("done")} />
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
] as const;

function ChatBlocksGallery() {
  return CHAT_BLOCKS.map(({ block, entries }) => (
    <GalleryState key={block} title="Chat blocks" code={`block=${block}`}>
      {/* The board draws message actions as hovered; show them so the snapshot and axe cover them. */}
      <div className="h-145 w-160 overflow-hidden rounded-card border border-line [&_[data-slot=message-actions]]:opacity-100">
        <ChatThread
          entries={entries}
          onCopy={block === "turn" ? noop : undefined}
          onOpenFile={block === "attachments" ? noop : undefined}
          renderImage={(path) => <GalleryScreenshot wide={path.endsWith("2.png")} />}
          renderMarkdown={(text) => (
            <MarkdownContent path="" text={text} variant="chat" onCopyCode={noop} />
          )}
          onKey={noop}
          onTerminal={noop}
        />
      </div>
    </GalleryState>
  ));
}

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

/** The request as it shows: inside the composer, above its text field (decision 0117). */
function InComposer({ refused, children }: { refused?: string; children: React.ReactNode }) {
  return (
    <div className="w-140 bg-surface-card">
      <ChatComposer onSend={noop} question={children} refused={refused} />
    </div>
  );
}

function RequestCardGallery() {
  return (
    <>
      {REQUEST_MODES.map(({ mode, options }) => (
        <GalleryState key={mode} title="Desk request card" code={`requestMode=${mode}`}>
          <InComposer
            refused={options ? "Pick an option to continue" : "Answer in the terminal to continue"}
          >
            <RequestCard {...GALLERY_REQUEST} options={options} onKey={noop} onTerminal={noop} />
          </InComposer>
        </GalleryState>
      ))}
      {/* Decision 0119: Claude Code's question tool gives the header, each option's description, and Other reply. */}
      <GalleryState title="Desk request card" code="requestMode=question">
        <InComposer refused="Pick an option to continue">
          <RequestCard
            {...GALLERY_REQUEST}
            {...GALLERY_REQUEST_QUESTION}
            onKey={noop}
            onTerminal={noop}
          />
        </InComposer>
      </GalleryState>
      <GalleryState title="Desk request card" code="requestMode=terminal">
        <InComposer refused="Answer in the terminal to continue">
          <RequestCard {...GALLERY_REQUEST} inTerminal onKey={noop} onTerminal={noop} />
        </InComposer>
      </GalleryState>
      {/* Decision 0092: answered elsewhere, the request shows who answered and what, then leaves. */}
      <GalleryState title="Answered on another device" code="requestMode=options settled">
        <InComposer>
          <RequestCard
            {...GALLERY_REQUEST}
            options={GALLERY_REQUEST_OPTIONS}
            settled={{ device: "iPhone", answer: { key: "1" } }}
            onKey={noop}
            onTerminal={noop}
          />
        </InComposer>
      </GalleryState>
      <GalleryState title="Answered in the terminal" code="settled device=null">
        <InComposer>
          <RequestCard
            {...GALLERY_REQUEST}
            settled={{ device: null }}
            onKey={noop}
            onTerminal={noop}
          />
        </InComposer>
      </GalleryState>
      <GalleryState title="Waiting, just started" code="waitedSince=now">
        <InComposer refused="Answer in the terminal to continue">
          <RequestCard
            {...GALLERY_REQUEST}
            waitedSince={GALLERY_REQUEST.now}
            onKey={noop}
            onTerminal={noop}
          />
        </InComposer>
      </GalleryState>
    </>
  );
}

// Capsule message composer (decision 0055): bottom of Bot chat, width matches DeskBotChat 680px column.
function MessageComposerGallery() {
  return (
    <>
      <GalleryState title="Full: attach, voice, send" code="onAttach onVoice">
        <div className="w-170 bg-surface-ground p-4">
          <MessageComposer
            label="Message Iris"
            placeholder="Message Iris"
            onSend={noop}
            onAttach={noop}
            onVoice={noop}
          />
        </div>
      </GalleryState>
      <GalleryState title="Send only" code="onSend">
        <div className="w-170 bg-surface-ground p-4">
          <MessageComposer label="Message Iris" placeholder="Message Iris" onSend={noop} />
        </div>
      </GalleryState>
      <GalleryState title="Disabled" code="disabled">
        <div className="w-170 bg-surface-ground p-4">
          <MessageComposer
            label="Message Iris"
            placeholder="Iris is paused"
            onSend={noop}
            onAttach={noop}
            onVoice={noop}
            disabled
          />
        </div>
      </GalleryState>
    </>
  );
}

export const chatEntries = {
  "chat-thread": { covers: [ChatThread], render: ChatThreadGallery },
  "chat-thread-states": { covers: [ChatThread], render: ChatThreadStatesGallery },
  "chat-blocks": { covers: [ChatThread], render: ChatBlocksGallery },
  "chat-tool-row": { covers: [ChatToolRow, ChatToolLines], render: ChatToolRowGallery },
  "chat-tool-group": { covers: [ChatToolGroup], render: ChatToolGroupGallery },
  "chat-task-board": { covers: [ChatTaskBoard], render: ChatTaskBoardGallery },
  "chat-working-line": { covers: [ChatWorkingLine], render: ChatWorkingLineGallery },
  "message-composer": { covers: [MessageComposer], render: MessageComposerGallery },
  "request-card": { covers: [RequestCard, ChatComposer], render: RequestCardGallery },
} satisfies GalleryGroup;
