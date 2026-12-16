import {
  ChatBackgroundStartRow,
  ChatBackgroundStrip,
  ChatComposer,
  type ChatBackgroundItem,
  type ChatSubagent,
  type ChatTool,
} from "../../ui/index.ts";
import type { GalleryGroup } from "../entry.ts";
import { GALLERY_CHAT_COMPOSER } from "../fixtures.ts";
import { GalleryState } from "../gallery-frame.tsx";

// Background work in the chat view (decision 0136): the strip over the composer, and the rows the stream keeps.

const noop = () => undefined;

// ChatThread board `activity` (decision 0136): the board's background subagents, command and monitor.
const BOT_SETTINGS_AGENT: ChatSubagent = {
  type: "general-purpose",
  task: "Redesign Bot settings board",
  meta: "Background · 41 tools · 6 m 34 s",
  toolCount: 41,
  durationMs: 394_000,
  status: "running",
  background: true,
  activity: { verb: "Bash", subject: "sed -n 20,30p docs/design/DeskBotChat.dc.html" },
  tools: [
    {
      id: "n1",
      label: "Read",
      summary: "docs/design/DeskBotChat.dc.html · 612 lines",
      status: "done",
    },
    {
      id: "n2",
      label: "Running",
      command: "sed -n 20,30p docs/design/DeskBotChat.dc.html",
      summary: "",
      status: "running",
    },
  ],
};

const EXPLORE_AGENT: ChatSubagent = {
  type: "Explore",
  task: "Find every record kind Claude Code writes to transcripts",
  meta: "Background · 9 tools · 2 m 14 s",
  toolCount: 9,
  durationMs: 134_000,
  status: "running",
  background: true,
  activity: { verb: "Read", subject: "contexts/conversations/src/claude-transcript.ts" },
  tools: [
    {
      id: "n3",
      label: "Read",
      summary: "contexts/conversations/src/claude-transcript.ts",
      status: "running",
    },
  ],
};

export const BACKGROUND_AGENTS = [BOT_SETTINGS_AGENT, EXPLORE_AGENT];

const BACKGROUND_COMMAND: ChatTool = {
  id: "check",
  kind: "command",
  label: "Ran",
  command: "pnpm check",
  summary: "Finished in the background",
  status: "done",
  background: true,
  backgroundTask: { description: "Run the full check", latest: "pnpm check", durationMs: 492_000 },
  block: {
    label: "Command output",
    lines: [{ parts: [{ text: "$ ", tone: "comment" }, { text: "pnpm check" }] }],
    lead: "Finished in the background",
  },
};

const BACKGROUND_MONITOR: ChatTool = {
  id: "monitor",
  kind: "other",
  label: "Monitor",
  summary: "Watch the gallery build for errors",
  outcome: "Failed",
  status: "failed",
  background: true,
  backgroundTask: {
    description: "Watch the gallery build for errors",
    latest: "error TS2322: Type 'string' is not assignable to type 'ChatToolStatus'.",
  },
};

const agentItem = (agent: ChatSubagent, id: string): ChatBackgroundItem => ({ id, agent });

const BACKGROUND_STATES = [
  {
    state: "running",
    items: BACKGROUND_AGENTS.map((agent, index) => agentItem(agent, `agent-${index}`)),
  },
  {
    state: "ended",
    items: [
      agentItem(BOT_SETTINGS_AGENT, "agent-0"),
      { id: "check", tool: BACKGROUND_COMMAND },
      { id: "monitor", tool: BACKGROUND_MONITOR },
    ],
  },
  {
    state: "collapsed",
    items: [...BACKGROUND_AGENTS, ...BACKGROUND_AGENTS].map((agent, index) =>
      agentItem(agent, `agent-${index}`),
    ),
  },
] as const;

// ChatThread board `activity=agents`, `activity=collapsed` and `plan=done` (decision 0136): the strip in the bottom
// stack, over the composer.
function ChatBackgroundStripGallery() {
  return BACKGROUND_STATES.map(({ state, items }) => (
    <GalleryState key={state} title="Background strip" code={`state=${state}`}>
      <div className="flex w-160 flex-col bg-surface-card pt-3">
        <ChatBackgroundStrip items={items} onDismiss={noop} />
        <ChatComposer onSend={noop} {...GALLERY_CHAT_COMPOSER} />
      </div>
    </GalleryState>
  ));
}

export const chatBackgroundEntries = {
  "chat-background-strip": {
    covers: [ChatBackgroundStrip, ChatBackgroundStartRow],
    render: ChatBackgroundStripGallery,
  },
} satisfies GalleryGroup;
