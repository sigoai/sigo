import { mount, signal, Storage, View } from "nsh";
import { Window } from "nsh/desktop";

import type { ChatUsageVm } from "../chat-usage.ts";
import { ChatComposer } from "../ChatComposer.tsx";
import type { AgentConfigOptionVm, ComposerAttachmentVm, SlashCommandVm } from "../types.ts";

export const FIXTURE_BOARD = "ChatComposer";
export const FIXTURE_WINDOW_ID = "fixture";
export const FIXTURE_SIZE = { width: 640, height: 380 } as const;
export const FIXTURE_THEMES = ["dark", "light"] as const;
export const FIXTURE_STATES = [
  { state: "idle" },
  { state: "plus" },
  { state: "typing" },
  { state: "mention" },
  { state: "image" },
  { state: "command" },
  { state: "skill" },
  { state: "usage" },
] as const;

async function readState(): Promise<string> {
  try {
    const raw = await Storage.getItem("sigo_fixture_state");
    if (!raw) return "idle";
    const parsed = JSON.parse(raw) as { state?: string };
    return parsed.state ?? "idle";
  } catch {
    // Fall back to default state when fixture storage is absent.
    return "idle";
  }
}

const state = await readState();
const isCodex = state === "command" || state === "skill";

const initialDraft =
  state === "typing"
    ? "Keep the failed dot in danger.\nThen run pnpm check and tell me what still fails."
    : state === "mention"
      ? "Compare @chat-"
      : state === "command"
        ? "/"
        : state === "skill"
          ? "$pl"
          : state === "image"
            ? "Fix the clipping in chat-thread.tsx, see screenshots"
            : "";

const draft = signal(initialDraft);

const configOptions: AgentConfigOptionVm[] = isCodex
  ? [
      {
        id: "model",
        name: "Model",
        category: null,
        value: "gpt-6.1",
        label: "GPT-6.1 Terra",
        note: null,
        more: null,
        choices: [{ value: "gpt-6.1", name: "GPT-6.1 Terra", description: null, danger: false }],
      },
      {
        id: "effort",
        name: "Effort",
        category: null,
        value: "xhigh",
        label: "xhigh",
        note: null,
        more: null,
        choices: [{ value: "xhigh", name: "xhigh", description: null, danger: false }],
      },
      {
        id: "permissions",
        name: "Permissions",
        category: null,
        value: "default",
        label: "Default",
        note: null,
        more: null,
        choices: [{ value: "default", name: "Default", description: null, danger: false }],
      },
    ]
  : [
      {
        id: "model",
        name: "Model",
        category: null,
        value: "opus",
        label: "Opus 5.5",
        note: null,
        more: null,
        choices: [{ value: "opus", name: "Opus 5.5", description: null, danger: false }],
      },
      {
        id: "effort",
        name: "Effort",
        category: null,
        value: "high",
        label: "High",
        note: null,
        more: null,
        choices: [{ value: "high", name: "High", description: null, danger: false }],
      },
    ];

const commands: SlashCommandVm[] = [
  {
    name: "/model",
    description: "choose what model and reasoning effort to use",
    terminal: true,
    hint: null,
  },
  {
    name: "/permissions",
    description: "choose what Codex is allowed to do",
    terminal: true,
    hint: null,
  },
  {
    name: "/review",
    description: "review my current changes and find issues",
    terminal: false,
    hint: null,
  },
  {
    name: "/new",
    description: "start a new chat during a conversation",
    terminal: false,
    hint: null,
  },
];

const skills: SlashCommandVm[] = [
  {
    name: "$playwright",
    description: "Drive a real browser to test and screenshot web pages",
    terminal: false,
    hint: null,
  },
  {
    name: "$plan-review",
    description: "Check an implementation plan against the codebase",
    terminal: false,
    hint: null,
  },
];

const files = [
  "apps/web/src/ui/chat-thread.tsx",
  "apps/web/src/ui/chat-thread.test.tsx",
  "apps/web/src/ui/chat-thread.spec.md",
];

// The board's sketch of a screenshot: a title bar, a line and a panel.
const SAMPLE_IMAGE = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 56 56" fill="gray"><rect x="6" y="8" width="44" height="6" rx="2" fill-opacity=".4"/><rect x="6" y="20" width="30" height="4" rx="2" fill-opacity=".25"/><rect x="6" y="30" width="44" height="18" rx="4" fill-opacity=".15"/></svg>',
)}`;

const attachments: ComposerAttachmentVm[] =
  state === "image"
    ? [
        { id: "img-1", preview: SAMPLE_IMAGE, reference: null },
        { id: "img-2", preview: SAMPLE_IMAGE, reference: "'/tmp/sigo-chat.png'" },
      ]
    : [];

const usage: ChatUsageVm | null =
  state === "usage"
    ? {
        updated: "Updated 2 min ago",
        windows: [
          { name: "5-hour limit", short: "5-hour", usedPercent: 34, resets: "Resets 3:40 PM" },
          { name: "Weekly limit", short: "weekly", usedPercent: 82, resets: "Resets Mon, 9:00 AM" },
        ],
      }
    : null;

mount(() => (
  <Window id={FIXTURE_WINDOW_ID} title="ChatComposer" defaultSize={FIXTURE_SIZE}>
    <View class="flex-1 justify-end bg-surface-card">
      <ChatComposer
        agentName={() => (isCodex ? "Codex" : "Claude Code")}
        composerState={() => "ready"}
        streaming={() => false}
        sending={() => false}
        answering={() => false}
        draft={draft}
        draftConflict={() => null}
        needsTerminalMessage={() => null}
        notice={() => null}
        activePermission={() => null}
        activePlan={() => []}
        configOptions={() => configOptions}
        commands={() => commands}
        skills={() => skills}
        fileCandidates={() => files}
        attachments={() => attachments}
        detailMode={() => "normal"}
        usage={() => usage}
        suggestion={() => null}
        initialUsageOpen={state === "usage"}
        nextStep={() => "none"}
        takesKeys={() => true}
        nextName={() => ""}
        onDraftChange={(val) => draft.set(val)}
        onSend={() => {}}
        onSay={() => {}}
        onNext={() => {}}
        onHome={() => {}}
        onDismissDraftConflict={() => {}}
        onDismissNotice={() => {}}
        onStop={() => {}}
        onAnswerPermission={() => {}}
        onSelectConfig={() => {}}
        onToggleDetailMode={() => {}}
        onAttachImage={() => {}}
        onPasteImages={() => false}
        onRemoveAttachment={() => {}}
        onOpenTerminal={() => {}}
      />
    </View>
  </Window>
));
