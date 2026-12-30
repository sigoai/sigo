// Gallery: the Chat view in the states of the IOSChat and IPadPortrait boards.
import type { ChatCommandList, ChatSnapshot, ChatTerminal } from "@sigo/conversations/client";
import { useState, type ComponentProps } from "react";
import { useWindowDimensions, View } from "react-native";

import {
  ChatSettingsSheet,
  ChatThread,
  JumpToLatest,
  RequestCard,
  useChatAnswer,
  WorkingText,
} from "../../../ui/index.ts";
import { COMMAND_LISTS } from "../chat-commands.ts";
import {
  asking,
  CHAT_BLOCK_ROWS,
  CHAT_RESULT_ROWS,
  CHAT_STEP_ROWS,
  chatSnapshot,
  chatState,
  QUESTIONS,
  STATUSES,
} from "../chat-states.ts";
import { FIXED_NOW, noop } from "../fixtures.ts";
import type { GalleryEntry, GalleryState } from "../gallery-types.ts";

const never = () => new Promise<never>(() => undefined);

function ChatDemo({
  snapshot,
  draft: initial = "",
  ...props
}: { readonly snapshot: ChatSnapshot; readonly draft?: string } & Partial<
  Omit<ComponentProps<typeof ChatThread>, "draft">
>) {
  const { height } = useWindowDimensions();
  const [draft, setDraft] = useState(initial);
  return (
    <View style={{ height: Math.min(720, height - 40) }}>
      <ChatThread
        chat={undefined}
        snapshot={snapshot}
        computer="MacBook Pro"
        agentName="Claude Code"
        folder="sigo"
        now={FIXED_NOW}
        draft={draft}
        onDraftChange={setDraft}
        pictures={{ items: [], take: () => noop, remove: noop, add: noop, problem: "" }}
        onOpenChanges={noop}
        onHome={noop}
        {...props}
      />
    </View>
  );
}

/** A terminal whose agent lists these; a tap that runs one does nothing. */
function lists(list: ChatCommandList | undefined): ChatTerminal {
  const chat: Pick<ChatTerminal, "readCommands" | "send"> = {
    readCommands: list ? async () => list : never,
    send: async () => undefined,
  };
  return chat as ChatTerminal;
}
const CLAUDE = { snapshot: chatSnapshot(), chat: lists(COMMAND_LISTS.claude) };
const CODEX = {
  snapshot: chatSnapshot({ agent: "codex", agentName: "Codex" }),
  chat: lists(COMMAND_LISTS.codex),
};

const LOADING = { connection: "waiting", state: undefined } as const;

const states: Readonly<Record<string, ComponentProps<typeof ChatDemo>>> = {
  question: { snapshot: chatSnapshot({ status: asking(QUESTIONS.options) }) },
  longOptions: { snapshot: chatSnapshot({ status: asking(QUESTIONS.longOptions) }) },
  many: { snapshot: chatSnapshot({ status: asking(QUESTIONS.many) }) },
  several: { snapshot: chatSnapshot({ status: asking(QUESTIONS.several) }) },
  permission: { snapshot: chatSnapshot({ status: asking(QUESTIONS.permission) }) },
  panel: { snapshot: chatSnapshot({ status: STATUSES.panel }) },
  password: { snapshot: chatSnapshot({ status: STATUSES.password }) },
  signIn: { snapshot: chatSnapshot({ status: STATUSES.signIn }) },
  answeredElsewhere: { snapshot: chatSnapshot({ status: STATUSES.answered }) },
  working: { snapshot: chatSnapshot({ status: STATUSES.working }) },
  steps: { snapshot: chatSnapshot({ rows: CHAT_STEP_ROWS }) },
  blocks: { snapshot: chatSnapshot({ rows: CHAT_BLOCK_ROWS }) },
  result: { snapshot: chatSnapshot({ rows: CHAT_RESULT_ROWS }), newResult: true },
  typing: { snapshot: chatSnapshot(), draft: "Use the settled state from the board." },
  image: {
    snapshot: chatSnapshot(),
    draft: "Make the card match this",
    pictures: {
      items: [
        { id: "first", uri: "", savedAs: "/tmp/first.png" },
        { id: "second", uri: "" },
      ],
      take: () => noop,
      remove: noop,
      add: noop,
      problem: "",
    },
  },
  commands: { ...CLAUDE, draft: "/" },
  commandsFilter: { ...CLAUDE, draft: "/de" },
  commandsLoading: { ...CLAUDE, chat: lists(undefined), draft: "/" },
  commandsNone: { ...CLAUDE, draft: "/dpl" },
  commandsFailed: {
    ...CLAUDE,
    chat: lists({ status: "failed", reason: "Claude Code did not answer in time." }),
    draft: "/",
  },
  codexCommands: { ...CODEX, draft: "/" },
  codexSkills: { ...CODEX, draft: "Look at the menu and $de" },
  loading: { snapshot: chatSnapshot({}, LOADING) },
  // The same as `loading`: the note comes after ten seconds.
  loadingLong: { snapshot: chatSnapshot({}, LOADING) },
  notStarted: { snapshot: chatSnapshot({ rows: [], status: STATUSES.notStarted }) },
  unavailable: { snapshot: chatSnapshot({ rows: [], status: STATUSES.whole }) },
  noAgent: { snapshot: chatSnapshot({ rows: [], status: STATUSES.noAgent }) },
  error: { snapshot: chatSnapshot({}, { ...LOADING, connection: "failed" }) },
  offline: { snapshot: chatSnapshot({}, { connection: "waiting" }), offline: true },
};

/** What the agent asks; a tap answers nothing. */
export function RequestDemo({
  request,
}: {
  readonly request: (typeof QUESTIONS)[keyof typeof QUESTIONS];
}) {
  const answering = useChatAnswer(request, never);
  return <RequestCard request={request} answering={answering} scrolls={false} />;
}

export const chatStateEntries: readonly GalleryEntry[] = [
  {
    component: "ChatThread",
    states: Object.entries(states).map(([state, props]): GalleryState => ({
      label: `IOSChat state=${state}`,
      render: () => <ChatDemo {...props} />,
    })),
  },
  {
    component: "RequestCard",
    states: Object.entries(QUESTIONS).map(([mode, request]): GalleryState => ({
      label: `platform=ios, requestMode=${mode}`,
      render: () => (
        <View className="overflow-hidden rounded-card bg-surface-card">
          <RequestDemo request={request} />
        </View>
      ),
    })),
  },
  {
    component: "ChatSettingsSheet",
    states: [
      {
        label: "IOSChat state=settings",
        render: () => (
          <View className="h-[480px] rounded-card bg-surface-modal">
            <ChatSettingsSheet
              chat={undefined}
              state={chatState({ status: STATUSES.settings })}
              onClose={noop}
            />
          </View>
        ),
      },
    ],
  },
  {
    component: "JumpToLatest",
    // It stands over the end of what scrolls, above the card.
    states: [0, 2].map((unread): GalleryState => ({
      label: unread === 0 ? "Nothing new" : `${unread} new`,
      render: () => (
        <View className="mt-[52px]">
          <JumpToLatest unread={unread} onPress={noop} />
        </View>
      ),
    })),
  },
  {
    component: "WorkingText",
    states: [{ label: "Working", render: () => <WorkingText>Running pnpm check</WorkingText> }],
  },
];
