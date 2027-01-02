import type { BotDecisionCardView, BotSummary, LocalTask } from "@sigo/bots/contract";
import type { FreshStart } from "@sigo/bots/headless";
/**
 * What the tests of a Bot's pages share: the Bot and its conversation, and the module mocks. `vi.mock` is per file, so
 * each file calls it with a factory from here; this module imports no app code at the top for that reason.
 */
import { noOutgoing } from "@sigo/bots/testing";
import { act, createElement, Fragment, useImperativeHandle, type ReactNode, type Ref } from "react";
import { vi } from "vitest";

import type { BotConversationRoutes } from "../bots/use-bot-conversation-page.tsx";
import type { BotConversationActions } from "../bots/use-bot-conversation.ts";
import { noLocalTasks } from "./no-local-tasks.ts";

/** What the native list, the message field and the system's question were told to do. */
export const native = {
  scrollToOffset: vi.fn(),
  scrollToIndex: vi.fn(),
  scrollToEnd: vi.fn(),
  /** Of a row that moves sideways. */
  scrollTo: vi.fn(),
  focus: vi.fn(),
  /** Presses the first answer of the last system question, which is the one that goes on. */
  confirm: () => {
    const [, answer] = native.ask.mock.lastCall ?? [];
    act(() => answer?.(0));
  },
  ask: vi.fn<
    (
      question: { readonly title?: string; readonly options: readonly string[] },
      answer: (index: number) => void,
    ) => void
  >(),
};

const place = () => ({ x: 20, y: 700, width: 200, height: 44 });

export function reactNativeMock() {
  return {
    AccessibilityInfo: { announceForAccessibility: vi.fn() },
    ActionSheetIOS: { showActionSheetWithOptions: native.ask },
    ActivityIndicator: "ActivityIndicator",
    Alert: { alert: vi.fn() },
    AppState: { currentState: "active", addEventListener: () => ({ remove() {} }) },
    FlatList: ({
      ref,
      data,
      inverted,
      renderItem,
      keyExtractor,
      ListHeaderComponent,
      ListFooterComponent,
      ItemSeparatorComponent,
      ...props
    }: {
      readonly ref?: Ref<unknown>;
      readonly data: readonly unknown[] | null | undefined;
      readonly inverted?: boolean;
      readonly renderItem: (info: { readonly item: unknown; readonly index: number }) => ReactNode;
      readonly keyExtractor?: (item: unknown, index: number) => string;
      readonly ListHeaderComponent?: ReactNode;
      readonly ListFooterComponent?: ReactNode;
      readonly ItemSeparatorComponent?: () => ReactNode;
    }) => {
      useImperativeHandle(ref, () => ({
        scrollToOffset: native.scrollToOffset,
        scrollToIndex: native.scrollToIndex,
        scrollToEnd: native.scrollToEnd,
      }));
      const rows = data ?? [];
      const ordered = inverted
        ? rows.map((item, index) => ({ item, index })).toReversed()
        : rows.map((item, index) => ({ item, index }));
      return createElement(
        "FlatList",
        { ...props, data, inverted },
        inverted ? ListFooterComponent : ListHeaderComponent,
        ordered.map(({ item, index }, position) =>
          createElement(
            Fragment,
            { key: keyExtractor ? keyExtractor(item, index) : String(index) },
            position > 0 && ItemSeparatorComponent ? createElement(ItemSeparatorComponent) : null,
            renderItem({ item, index }),
          ),
        ),
        inverted ? ListHeaderComponent : ListFooterComponent,
      );
    },
    Image: "Image",
    KeyboardAvoidingView: "KeyboardAvoidingView",
    Linking: { openURL: vi.fn(async () => undefined) },
    Modal: "Modal",
    Platform: { OS: "ios", Version: 18 },
    Pressable: "Pressable",
    ScrollView: ({ ref, ...props }: { readonly ref?: Ref<unknown> }) => {
      useImperativeHandle(ref, () => ({
        scrollTo: native.scrollTo,
        scrollToEnd: native.scrollToEnd,
      }));
      return createElement("ScrollView", props);
    },
    StyleSheet: { absoluteFill: {}, hairlineWidth: 0.5, create: <T,>(styles: T) => styles },
    Text: "Text",
    TextInput: ({ ref, ...props }: { readonly ref?: Ref<{ readonly focus: () => void }> }) => {
      useImperativeHandle(ref, () => ({ focus: native.focus, getBoundingClientRect: place }));
      return createElement("TextInput", props);
    },
    View: ({ ref, ...props }: { readonly ref?: Ref<unknown> }) => {
      useImperativeHandle(ref, () => ({ getBoundingClientRect: place }));
      return createElement("View", props);
    },
    useWindowDimensions: () => ({ width: 390, height: 844 }),
  };
}

/** The parts of the UI index that the Bot pages take. All but the sheet, whose content is always there, are real. */
export async function uiMock() {
  const parts = await Promise.all([
    import("../ui/foundation/columnWidth.ts"),
    import("../ui/infra/confirm-destructive/useConfirmDestructive.ts"),
    import("../ui/infra/sheet/useSheet.ts"),
    import("../ui/patterns/bot-decision-card/BotDecisionCard.tsx"),
    import("../ui/patterns/bot-message/BotMessage.tsx"),
    import("../ui/patterns/bot-reply/BotReplyNote.tsx"),
    import("../ui/patterns/callout/Callout.tsx"),
    import("../ui/patterns/local-task-rows/LocalTaskRows.tsx"),
    import("../ui/patterns/page-title/PageTitle.tsx"),
    import("../ui/patterns/review-card/AgentRequestCard.tsx"),
    import("../ui/patterns/review-card/FailedQuestionCard.tsx"),
    import("../ui/patterns/settings-group/SettingsGroup.tsx"),
    import("../ui/patterns/settings-row/SettingsRow.tsx"),
    import("../ui/primitives/agent-mark/AgentMark.tsx"),
    import("../ui/primitives/bot-avatar/BotAvatar.tsx"),
    import("../ui/primitives/button/Button.tsx"),
    import("../ui/primitives/toggle/Toggle.tsx"),
    import("../ui/primitives/connector-mark/ConnectorMark.tsx"),
    import("../ui/primitives/icon/Icon.tsx"),
    import("../ui/primitives/input/Input.tsx"),
    import("../ui/primitives/segmented/Segmented.tsx"),
    import("../ui/primitives/skeleton/Skeleton.tsx"),
    import("../ui/primitives/spinner/Spinner.tsx"),
    import("../ui/primitives/state-mark/StateMark.tsx"),
  ]);
  return {
    ...Object.assign({}, ...parts),
    LoadingPanel: "LoadingPanel",
    Skeleton: "Skeleton",
    SkeletonList: "SkeletonList",
    ChoiceSheet: "ChoiceSheet",
    Sheet: "Sheet",
    SheetHeader: ({ titleView, ...props }: { readonly titleView?: ReactNode }) =>
      createElement("SheetHeader", props, titleView),
    SheetScrollView: "SheetScrollView",
    WorkingText: (props: object) => createElement("Text", props),
  };
}

export const svgMock = () => ({
  default: "Svg",
  Circle: "Circle",
  Defs: "Defs",
  FeGaussianBlur: "FeGaussianBlur",
  Filter: "Filter",
  G: "G",
  LinearGradient: "LinearGradient",
  Mask: "Mask",
  Path: "Path",
  Polygon: "Polygon",
  Rect: "Rect",
  Stop: "Stop",
});

export const safeAreaMock = () => ({
  SafeAreaView: "SafeAreaView",
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
});

export function sampleBot(overrides: Partial<BotSummary> = {}): BotSummary {
  return {
    id: "iris",
    ownerConversationId: "iris",
    ownerConversationScope: "main" as const,
    environmentId: "env-mac",
    name: "Iris",
    preset: "issue-to-pr",
    avatar: { seed: 1, tone: 1 },
    responsibility: "Ship fixes",
    runtime: "local",
    agentDriver: "claude-code",
    status: "active",
    createdAt: 1000,
    updatedAt: 2000,
    lastActivityAt: 2000,
    lastMessagePreview: "",
    lastMessageSeq: 4,
    readSeq: 4,
    unread: false,
    needsYouCount: 0,
    inProgressCount: 0,
    pausedAt: null,
    soulUpdatedAt: 1000,
    soulUpdatedBy: "user",
    memoryUpdatedAt: 1000,
    memoryUpdatedBy: "user",
    memoryNoteCount: 2,
    autonomyLevel: "answer_for_me",
    guardrails: [],
    ...overrides,
  };
}

/** A Task whose agent works on it. */
export function localTask(id: string, overrides: Partial<LocalTask> = {}): LocalTask {
  return {
    id,
    botId: "iris",
    title: `Task ${id}`,
    description: "",
    checklist: [],
    requirementsVersion: 1,
    state: "working",
    attempts: [
      {
        id: `${id}-a1`,
        state: "running",
        origin: "dispatched",
        requirementsVersion: 1,
        createdAt: 1000,
      },
    ],
    revisions: [],
    openDecisions: [],
    keptWorktrees: [],
    agentRequests: [],
    ...overrides,
  };
}

type CardOf<Kind extends BotDecisionCardView["kind"]> = Extract<
  BotDecisionCardView,
  { readonly kind: Kind }
>;

export function approvalCard(
  id: string,
  overrides: Partial<Omit<CardOf<"guardrail">, "kind">> = {},
): CardOf<"guardrail"> {
  return {
    id,
    botId: "iris",
    conversationId: "iris",
    kind: "guardrail",
    status: "pending",
    version: 1,
    createdAt: 1000,
    updatedAt: 1000,
    payload: {
      title: "Merge #12?",
      ruleId: "merge_main",
      ruleLabel: "Merging into main needs your approval",
      actionCommand: "gh pr merge 12",
    },
    ...overrides,
  };
}

export function questionCard(
  id: string,
  overrides: Partial<Omit<CardOf<"question">, "kind">> = {},
): CardOf<"question"> {
  return {
    id,
    botId: "iris",
    conversationId: "iris",
    kind: "question",
    status: "pending",
    version: 1,
    createdAt: 1000,
    updatedAt: 1000,
    payload: {
      title: "Safari payment button",
      prompt: "Also fix Chrome?",
      answerableOn: "trusted_device",
      options: [
        { key: "1", label: "Fix together" },
        { key: "2", label: "Ignore for now" },
      ],
    },
    ...overrides,
  };
}

export const freshStart: FreshStart = {
  pending: false,
  problem: null,
  waiting: false,
  reset: () => undefined,
  start: () => undefined,
};

export type FakeConversation = Omit<BotConversationActions, "liveConversation">;

/** The ways to the other pages of the Bot, none of which is taken here. */
export function botRoutes(): BotConversationRoutes {
  return {
    openList: vi.fn(),
    opened: vi.fn(),
    moveTo: vi.fn(),
    goTo: vi.fn(),
    gone: vi.fn(),
    showTask: vi.fn(),
    leave: vi.fn(),
  };
}

/** A conversation whose computer takes everything. */
export function botConversation({
  state,
  ...overrides
}: Partial<Omit<FakeConversation, "state">> & {
  readonly state?: Partial<BotConversationActions["state"]>;
} = {}): FakeConversation {
  return {
    state: {
      bot: sampleBot(),
      items: [],
      documents: [],
      outsideConversations: [],
      conversationList: [],
      decisionCards: [],
      activeTurn: null,
      deleted: false,
      ...state,
    },
    cards: state?.decisionCards ?? [],
    conversations: { rows: [], archived: [], notRead: 0 },
    working: [],
    loading: false,
    failure: null,
    retry: vi.fn(),
    outgoing: { ...noOutgoing, say: vi.fn(noOutgoing.say) },
    waitsFor: { kind: "computer" },
    stopping: false,
    stopTurn: vi.fn(async () => undefined),
    localTasks: noLocalTasks(),
    target: noLocalTasks().target,
    answeringCardId: null,
    previewBusy: false,
    answerCard: vi.fn<FakeConversation["answerCard"]>(async () => ({ ok: true }) as never),
    replyCard: vi.fn(async () => undefined),
    freshStart,
    freshStartIn: () => freshStart,
    updateBotAction: vi.fn(async () => undefined),
    updatePolicy: vi.fn(async () => undefined),
    saveDocument: vi.fn(async () => undefined),
    undoMemory: vi.fn(async () => undefined),
    removeBot: vi.fn(async () => undefined),
    openPreview: vi.fn(),
    ...overrides,
  };
}
