import { localTasksQueryOptions, useLocalTaskCards } from "@sigo/bots/headless";
import {
  AgentRequestKind,
  AgentRequestState,
  DaemonRpcError,
  DeliveryReviewState,
  DOMAIN_CODES,
  LocalTaskState,
  StatusCode,
  TaskAttemptOrigin,
  TaskAttemptState,
} from "@sigo/daemon-protocol";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { createRoot, type TestInstance } from "test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { WaitingLocalTask } from "../bots/use-account-bots.ts";
import { NEW_CARD_MS } from "../ui/patterns/request-card/useChatAnswer.ts";
import { InboxLocalTasks } from "./inbox-local-tasks.tsx";

type Changes = Readonly<Record<string, unknown>>;

/** The Tasks of the computer by Bot, as they are on the wire, and what was sent to it. */
const computer = vi.hoisted(() => ({
  tasks: new Map<string, Changes>(),
  sent: [] as unknown[],
  /** What the computer does with the next answers instead of taking them. */
  refuse: undefined as (() => never) | undefined,
  background: undefined as (() => void) | undefined,
}));

vi.mock("react-native", async () => {
  const { createElement } = await import("react");
  return {
    AppState: {
      addEventListener: (_: string, listen: (state: string) => void) => {
        computer.background = () => listen("background");
        return { remove: () => (computer.background = undefined) };
      },
    },
    Keyboard: { dismiss: () => undefined },
    Pressable: "Pressable",
    ScrollView: "ScrollView",
    StyleSheet: { hairlineWidth: 0.5 },
    Text: "Text",
    TextInput: "TextInput",
    View: (props: { children: ReactNode }) => createElement("View", props),
  };
});
vi.mock("react-native-svg", () => ({ default: "Svg", Circle: "Circle", Path: "Path" }));
vi.mock("../ui/primitives/icon/Icon.tsx", () => ({ Icon: "Icon" }));
vi.mock("../ui/primitives/bot-avatar/BotAvatar.tsx", () => ({ BotAvatar: "BotAvatar" }));
vi.mock("../ui/primitives/skeleton/Skeleton.tsx", () => ({ Skeleton: "Skeleton" }));
vi.mock("../ui/primitives/button/Button.tsx", async () => {
  const { createElement } = await import("react");
  return {
    Button: ({ children, ...props }: { children: string }) =>
      createElement("Button", props, createElement("Text", {}, children)),
  };
});
vi.mock("../ui/index.ts", async () => ({
  ...(await import("../ui/primitives/button/Button.tsx")),
  BotAvatar: "BotAvatar",
  ListSectionHeader: "ListSectionHeader",
  Skeleton: "Skeleton",
  StatusDot: "StatusDot",
}));
vi.mock("../platform/theme/useThemeColors.ts", () => ({
  useThemeColors: () => new Proxy({}, { get: (_, key) => String(key) }),
}));
vi.mock("../platform/theme/themeState.ts", () => ({ useMobilePlatform: () => "ios" }));
vi.mock("../page-header/page-stack.tsx", () => ({ PageStack: "PageStack" }));
vi.mock("../page-header/screen-modal.tsx", () => ({ ScreenModal: "ScreenModal" }));
vi.mock("../bots/use-bot-local-tasks.ts", () => ({
  useBotLocalTasks: ({ botId, ...reach }: Reach & { botId: string }) => ({
    ...useLocalTaskCards(target, botId, reach, () => "click"),
    target,
  }),
}));

type Reach = Parameters<typeof useLocalTaskCards>[2];

const target = {
  environmentKey: "env",
  environmentId: "env",
  rpc: createFakeRpcClient(({ method, input }) => {
    const { botId, taskId } = input as { botId?: string; taskId?: string };
    if (method === "ListLocalTasks") return { tasks: [computer.tasks.get(botId ?? "")] };
    const { operationId: _, ...answer } = { method, ...input } as Changes;
    computer.sent.push(answer);
    if (computer.refuse) computer.refuse();
    const bot = taskId?.replace("task-", "") ?? "";
    computer.tasks.set(bot, method === "DiscardKeptWorktree" ? done(bot) : accepted(bot));
    return { task: computer.tasks.get(bot) };
  }),
} as unknown as Parameters<typeof useLocalTaskCards>[0];

const attempt = {
  id: "a1",
  state: TaskAttemptState.DELIVERED,
  origin: TaskAttemptOrigin.DISPATCHED,
  requirementsVersion: 1,
  createdAt: 0,
};
const revision = {
  number: 1,
  attemptId: "a1",
  review: DeliveryReviewState.OPEN,
  summary: "Fixed it",
  presentedAt: 0,
};

function review(botId: string, changes: Changes = {}): Changes {
  return {
    id: `task-${botId}`,
    botId,
    title: `Task of ${botId}`,
    description: "",
    checklist: [],
    requirementsVersion: 1,
    state: LocalTaskState.NEEDS_YOU,
    attempts: [attempt],
    revisions: [revision],
    openDecisions: [{ decision: { case: "reviewRevision", value: 1 } }],
    ...changes,
  };
}
const done = (botId: string) =>
  review(botId, {
    state: LocalTaskState.DONE,
    acceptedRevision: 1,
    revisions: [{ ...revision, review: DeliveryReviewState.ACCEPTED, answer: { answeredAt: 0 } }],
    openDecisions: [],
  });
const accepted = done;
const kept = (botId: string, discardToken: string) => ({
  ...done(botId),
  keptWorktrees: [{ attemptId: "a1", directory: "/tmp/w", reason: "", discardToken }],
});
const asks = (botId: string, request: Changes, open = "questionRequestId") =>
  review(botId, {
    attempts: [{ ...attempt, state: TaskAttemptState.RUNNING }],
    revisions: [],
    openDecisions: [{ decision: { case: open, value: "q1" } }],
    agentRequests: [
      {
        id: "q1",
        attemptId: "a1",
        kind: AgentRequestKind.QUESTION,
        state: AgentRequestState.WAITS_FOR_OWNER,
        askedAt: 0,
        ...request,
      },
    ],
  });

function waiting(botId: string, since: number, offline = false): WaitingLocalTask {
  return {
    task: {
      environmentId: "env",
      botId,
      taskId: `task-${botId}`,
      title: `Task of ${botId}`,
      waitsFor: "review",
      since,
      bot: botId ? { id: botId, name: botId, avatar: { seed: 1, tone: 1 } } : undefined,
    } as WaitingLocalTask["task"],
    computer: { kind: "own", name: "Studio" },
    offline,
  };
}

function textOf(node: TestInstance): string {
  return node.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");
}

const isHidden = (node: TestInstance): boolean =>
  (node.props["style"] as { display?: string } | undefined)?.display === "none" ||
  (node.parent !== null && typeof node.parent === "object" && isHidden(node.parent));

const later = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));

async function home(first: readonly WaitingLocalTask[]) {
  const root = createRoot();
  const queries = createTestQueryClient();
  const opened = vi.fn();
  for (const { task } of first) {
    if (!computer.tasks.has(task.botId)) computer.tasks.set(task.botId, review(task.botId));
    // Read while the computer was still there.
    await queries.fetchQuery(localTasksQueryOptions(target, task.botId));
  }
  const show = async (items: readonly WaitingLocalTask[]) => {
    await act(async () =>
      root.render(
        <QueryClientProvider client={queries}>
          <InboxLocalTasks
            service={new URL("https://sigo.example")}
            waiting={items}
            now={0}
            onOpenBot={opened}
          />
        </QueryClientProvider>,
      ),
    );
    await later(1);
  };
  await show(first);
  const all = (type: string) =>
    root.container.queryAll((node: TestInstance) => node.type === type && !isHidden(node));
  return {
    opened,
    show,
    close: () => act(async () => root.unmount()),
    /** The computer tells of a change, so the Tasks are read again. */
    async reread() {
      await act(async () => void queries.invalidateQueries());
      await later(1);
    },
    cards: () =>
      all("View")
        .filter(({ props }) => props["testID"] === "review-card")
        .map(({ props }) => String(props["accessibilityLabel"])),
    text: () => all("Text").map(textOf).join(" | "),
    typed: () => all("TextInput").map(({ props }) => props["value"]),
    async write(text: string) {
      const [field] = all("TextInput");
      await act(async () => (field?.props["onChangeText"] as (text: string) => void)(text));
    },
    async press(name: string) {
      const button = [...all("Button"), ...all("Pressable")].find(
        (node) => textOf(node) === name || node.props["accessibilityLabel"] === name,
      );
      if (!button) throw new Error(`No button ${name}`);
      await act(async () => (button.props["onPress"] as () => void)());
      await later(1);
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  computer.tasks.clear();
  computer.sent.length = 0;
  computer.refuse = undefined;
});
afterEach(() => void vi.useRealTimers());

const accept = (botId: string) => ({
  method: "AcceptDelivery",
  taskId: `task-${botId}`,
  revision: 1,
});
const discard = (discardToken: string) => ({
  method: "DiscardKeptWorktree",
  taskId: "task-iris",
  attemptId: "a1",
  discardToken,
});
const refusal = (code: string, words: string) => () => {
  throw new DaemonRpcError(StatusCode.FAILED_PRECONDITION, code, words);
};

it("opens a personal Review without a Bot conversation", async () => {
  const deck = await home([waiting("", 1)]);
  expect(deck.cards()).toEqual(["Review r1: Task of "]);
  expect(deck.text()).not.toContain("Open chat");
  await deck.press("Accept");
  await later(5_000);
  expect(computer.sent).toEqual([accept("")]);
});

it("shows the longest wait whole, and what cannot be answered now behind the others", async () => {
  const deck = await home([waiting("away", 1, true), waiting("iris", 2), waiting("nova", 3)]);
  expect(deck.cards()).toEqual(["Review: Task of iris"]);
  await deck.press("away, Computer offline, Task of away");
  expect(deck.cards()).toEqual(["Review: Task of away"]);
  expect(deck.text()).toContain("Computer offline");
});

it("holds an answer for five seconds while the next card moves up, and Undo takes it back", async () => {
  const deck = await home([waiting("iris", 1), waiting("nova", 2)]);
  await deck.press("Accept");
  expect(deck.cards()).toEqual(["Review: Task of nova"]);
  await later(4_900);
  await deck.press("Undo");
  expect(deck.cards()).toEqual(["Review: Task of iris"]);
  await later(60_000);
  expect(computer.sent).toEqual([]);

  await deck.press("Accept");
  await later(5_000);
  expect(computer.sent).toEqual([accept("iris")]);
});

it("sends a held answer when the next one is given and when Home closes", async () => {
  const deck = await home([waiting("iris", 1), waiting("nova", 2)]);
  await deck.press("Accept");
  await deck.press("Accept");
  await later(1);
  expect(computer.sent).toEqual([accept("iris")]);
  await deck.close();
  expect(computer.sent).toEqual([accept("iris"), accept("nova")]);
});

it("Later puts a card at the end, and Open chat leads to its Bot", async () => {
  const deck = await home([waiting("iris", 1), waiting("nova", 2)]);
  await deck.press("Later");
  expect(deck.cards()).toEqual(["Review: Task of nova"]);
  await deck.press("Open chat");
  expect(deck.opened).toHaveBeenCalledWith({ environmentId: "env", botId: "nova" });
});

it("says that the card in front was answered elsewhere, and leaves the next one to a press", async () => {
  const deck = await home([waiting("iris", 1), waiting("nova", 2)]);
  computer.tasks.set("iris", accepted("iris"));
  await deck.reread();
  await deck.show([waiting("nova", 2)]);
  expect(deck.cards()).toEqual([]);
  expect(deck.text()).toContain("Accepted on another device");
  await deck.press("nova, Review, Task of nova");
  expect(deck.cards()).toEqual(["Review: Task of nova"]);
});

it("shows that a Guardrail waits, and leads to the conversation to decide it", async () => {
  const stopped = {
    kind: AgentRequestKind.PERMISSION,
    questions: [{ text: "Allow this command?", options: [{ label: "Yes, always" }] }],
    command: "git push origin main",
    guardrail: "Merge to main",
    canApprove: true,
  };
  computer.tasks.set("iris", asks("iris", stopped, "guardrailRequestId"));
  const deck = await home([waiting("iris", 1)]);
  expect(deck.text()).toContain("Run this command?");
  await expect(deck.press("Approve")).rejects.toThrow("No button");
  await deck.press("Review");
  expect(deck.opened).toHaveBeenCalledWith({ environmentId: "env", botId: "iris" });
});

it("sends a held answer at once when the app goes to the background", async () => {
  const deck = await home([waiting("iris", 1)]);
  await deck.press("Accept");
  expect(computer.sent).toEqual([]);
  await act(async () => computer.background?.());
  await later(1);
  expect(computer.sent).toEqual([accept("iris")]);
  await later(60_000);
  expect(computer.sent).toHaveLength(1);
});

it("brings a card back with the reason when its computer goes offline before the answer left", async () => {
  const deck = await home([waiting("iris", 1), waiting("nova", 2)]);
  await deck.press("Accept");
  await deck.show([waiting("iris", 1, true), waiting("nova", 2)]);
  await later(5_000);
  expect(computer.sent).toEqual([]);
  expect(deck.cards()).toEqual(["Review: Task of iris"]);
  expect(deck.text()).toContain("Computer offline");
  expect(deck.text()).toContain("Your answer was not sent.");
});

it("brings the changes back when the computer refuses to discard them", async () => {
  computer.tasks.set("iris", kept("iris", "seen"));
  const deck = await home([waiting("iris", 1), waiting("nova", 2)]);
  await deck.press("Discard changes\u2026");
  await deck.press("Discard changes");
  computer.refuse = () => {
    // Something changed in the Worktree after the press, which only the computer knew.
    computer.tasks.set("iris", kept("iris", "newer"));
    return refusal(DOMAIN_CODES.VERSION_CONFLICT, "")();
  };
  await later(5_000);
  expect(computer.sent).toEqual([discard("seen")]);
  expect(deck.text()).toContain("Not sent. Something changed meanwhile. Look at it again.");
});

it("never discards changes that came after the press", async () => {
  computer.tasks.set("iris", kept("iris", "seen"));
  const deck = await home([waiting("iris", 1), waiting("nova", 2)]);
  await deck.press("Discard changes\u2026");
  await deck.press("Discard changes");
  computer.tasks.set("iris", kept("iris", "newer"));
  await deck.reread();
  await later(5_000);
  expect(computer.sent).toEqual([]);
  expect(deck.text()).toContain("Not sent. Something changed meanwhile. Look at it again.");
});

it("says that a held answer was not sent when nothing is left to decide", async () => {
  computer.tasks.set("iris", kept("iris", "seen"));
  const deck = await home([waiting("iris", 1), waiting("nova", 2)]);
  await deck.press("Discard changes\u2026");
  await deck.press("Discard changes");
  computer.tasks.set("iris", accepted("iris"));
  await deck.reread();
  await later(5_000);
  expect(computer.sent).toEqual([]);
  expect(deck.text()).toContain("Not sent. Nothing is left to decide here.");
  await deck.press("Close");
  expect(deck.cards()).toEqual(["Review: Task of nova"]);
});

it("does not accept a newer result than the one that was on the screen", async () => {
  const deck = await home([waiting("iris", 1), waiting("nova", 2)]);
  await deck.press("Accept");
  const old = { ...revision, review: DeliveryReviewState.SUPERSEDED, supersededBy: 2 };
  computer.tasks.set(
    "iris",
    review("iris", {
      attempts: [attempt, { ...attempt, id: "a2", origin: TaskAttemptOrigin.CHANGES_REQUESTED }],
      revisions: [old, { ...revision, number: 2, attemptId: "a2" }],
      openDecisions: [{ decision: { case: "reviewRevision", value: 2 } }],
    }),
  );
  await deck.reread();
  await later(5_000);
  expect(computer.sent).toEqual([]);
  expect(deck.text()).toContain("There is a newer result");
  await expect(deck.press("Accept")).rejects.toThrow("No button");
  await deck.press("Show it");
  expect(deck.text()).not.toContain("There is a newer result");
});

it("keeps the words of an answer after Undo and after a failure", async () => {
  const [first, second] = [{ label: "Red" }, { label: "S" }];
  computer.tasks.set(
    "iris",
    asks("iris", {
      questions: [
        { text: "Which color?", options: [first], ownWords: true },
        { text: "Which size?", options: [second], ownWords: true },
      ],
    }),
  );
  const deck = await home([waiting("iris", 1), waiting("nova", 2)]);
  await later(NEW_CARD_MS + 20);
  await deck.press("Red");
  await deck.press("Answer in your own words\u2026");
  await deck.write("As large as it gets");
  await deck.press("Send");
  await deck.press("Undo");
  expect(deck.text()).toContain("Which size?");
  expect(deck.typed()).toEqual(["As large as it gets"]);
  computer.refuse = refusal(DOMAIN_CODES.INVALID_REQUEST, "The agent is busy.");
  await deck.press("Send");
  await later(5_000);
  expect(deck.text()).toContain("Not sent. The agent is busy.");
  expect(deck.typed()).toEqual(["As large as it gets"]);
});
