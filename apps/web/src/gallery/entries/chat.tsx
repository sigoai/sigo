import { toChatEntries } from "../../features/conversations/chat-entries.ts";
import { HighlightedToolLines } from "../../features/conversations/chat-tool-lines.tsx";
import { MarkdownContent } from "../../features/files/markdown-preview.tsx";
import {
  ChatThread,
  ChatToolGroup,
  ChatToolLines,
  ChatToolRow,
  MessageComposer,
  RequestCard,
  type ChatTool,
} from "../../ui/index.ts";
import type { GalleryGroup } from "../entry.ts";
import {
  GALLERY_CHAT_BLOCKS_MARKDOWN,
  GALLERY_CHAT_BLOCKS_NOTICES,
  GALLERY_CHAT_BLOCKS_SUBAGENT,
  GALLERY_CHAT_BLOCKS_BACKGROUND,
  GALLERY_CHAT_BLOCKS_TURN,
  GALLERY_CHAT_COMPOSER,
  GALLERY_CHAT_ENTRIES,
  GALLERY_CHAT_TOOL_ENTRIES,
  GALLERY_REQUEST,
  GALLERY_REQUEST_OPTIONS,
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
      <GalleryState title="Agent working: running strip above the composer" code="activity=agents">
        <div className="h-100 w-160 overflow-hidden rounded-card border border-line">
          <ChatThread
            entries={GALLERY_CHAT_ENTRIES}
            activity={{ detail: "1 m 02 s · 3.2k tokens" }}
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

function RequestCardGallery() {
  return (
    <>
      {REQUEST_MODES.map(({ mode, options }) => (
        <GalleryState key={mode} title="Desk request card" code={`requestMode=${mode}`}>
          <div className="w-140 bg-surface-card p-3">
            <RequestCard {...GALLERY_REQUEST} options={options} onKey={noop} onTerminal={noop} />
          </div>
        </GalleryState>
      ))}
      {/* Decision 0092: answered elsewhere, the card turns neutral and shows who answered and what, then leaves. */}
      <GalleryState title="Answered on another device" code="requestMode=options settled">
        <div className="w-140 bg-surface-card p-3">
          <RequestCard
            {...GALLERY_REQUEST}
            options={GALLERY_REQUEST_OPTIONS}
            settled={{ device: "iPhone", answer: { key: "1" } }}
            onKey={noop}
            onTerminal={noop}
          />
        </div>
      </GalleryState>
      <GalleryState title="Answered in the terminal" code="settled device=null">
        <div className="w-140 bg-surface-card p-3">
          <RequestCard
            {...GALLERY_REQUEST}
            settled={{ device: null }}
            onKey={noop}
            onTerminal={noop}
          />
        </div>
      </GalleryState>
      <GalleryState title="Only request waiting, just started" code="others=0">
        <div className="w-140 bg-surface-card p-3">
          <RequestCard
            {...GALLERY_REQUEST}
            waitedSince={GALLERY_REQUEST.now}
            others={0}
            onKey={noop}
            onTerminal={noop}
          />
        </div>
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
  "message-composer": { covers: [MessageComposer], render: MessageComposerGallery },
  "request-card": { covers: [RequestCard], render: RequestCardGallery },
} satisfies GalleryGroup;
