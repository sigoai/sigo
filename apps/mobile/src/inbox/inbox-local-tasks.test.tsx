import type { LocalTask } from "@sigo/bots/contract";
import type { useLocalTaskCards } from "@sigo/bots/headless";
import { act, type ReactNode } from "react";
import { createRoot, type TestInstance } from "test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { WaitingLocalTask } from "../bots/use-account-bots.ts";
import { InboxLocalTasks } from "./inbox-local-tasks.tsx";

type Answer = Parameters<ReturnType<typeof useLocalTaskCards>["answer"]>[1];

/** The Tasks of the computer, and what was sent to it. */
const computer = vi.hoisted(() => ({
  settled: new Map<string, "here" | "elsewhere">(),
  sent: [] as unknown[],
  /** A Guardrail stopped the agent. */
  stopped: false,
}));

vi.mock("react-native", async () => {
  const { createElement } = await import("react");
  return {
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
  useBotLocalTasks: ({ botId, offline }: { botId: string; offline: boolean }) => {
    const task = { id: `task-${botId}`, title: `Task of ${botId}` } as LocalTask;
    const settled = computer.settled.get(botId);
    let review: object = { state: "open", delivery: { state: "idle" } };
    if (offline)
      review = { state: "offline", computer: { kind: "own", name: "Studio" }, readAgo: "4m" };
    if (settled) review = { state: "accepted", when: "now", elsewhere: settled === "elsewhere" };
    if (computer.stopped)
      return { loading: false, failed: false, cards: [stoppedCard(task)], answer: vi.fn() };
    return {
      loading: false,
      failed: false,
      cards: [
        {
          kind: "review",
          key: `${botId}:r1`,
          task,
          open: !settled,
          answeredHere: settled === "here",
          view: {
            taskTitle: task.title,
            revision: 1,
            waiting: "2m",
            agentSummary: "Fixed it",
            checklist: [],
            pictures: [],
            changes: { kind: "none" },
            review,
          },
        },
      ],
      answer: (card: { task: LocalTask }, answer: Answer) => {
        computer.sent.push([card.task.id, answer.kind]);
        computer.settled.set(botId, "here");
      },
    };
  },
}));

function stoppedCard(task: LocalTask) {
  return {
    kind: "request",
    key: `${task.id}:q1`,
    task,
    open: true,
    answeredHere: false,
    requestId: "q1",
    view: {
      taskTitle: task.title,
      waiting: "2m",
      guardrail: "Merge to main",
      about: "",
      command: "git push origin main",
      files: [],
      ask: { kind: "approval", question: "Allow this command?" },
      state: { state: "open", delivery: { state: "idle" } },
    },
  };
}

function waiting(botId: string, since: number, offline = false): WaitingLocalTask {
  return {
    task: {
      environmentId: "env",
      botId,
      taskId: `task-${botId}`,
      title: `Task of ${botId}`,
      waitsFor: "review",
      since,
      bot: { id: botId, name: botId, avatar: { seed: 1, tone: 1 } },
    } as WaitingLocalTask["task"],
    computer: { kind: "own", name: "Studio" },
    offline,
  };
}

function textOf(node: TestInstance): string {
  return node.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");
}

async function home(first: readonly WaitingLocalTask[]) {
  const root = createRoot();
  const opened = vi.fn();
  const show = (items: readonly WaitingLocalTask[]) =>
    act(async () =>
      root.render(
        <InboxLocalTasks
          service={new URL("https://sigo.example")}
          waiting={items}
          now={0}
          onOpenBot={opened}
        />,
      ),
    );
  await show(first);
  const all = (type: string) => root.container.queryAll((node: TestInstance) => node.type === type);
  return {
    opened,
    show,
    close: () => act(async () => root.unmount()),
    cards: () =>
      all("View")
        .filter(({ props }) => props["testID"] === "review-card")
        .map(({ props }) => String(props["accessibilityLabel"])),
    text: () => textOf(root.container),
    async press(name: string) {
      const button = [...all("Button"), ...all("Pressable")].find(
        (node) => textOf(node) === name || node.props["accessibilityLabel"] === name,
      );
      if (!button) throw new Error(`No button ${name}`);
      await act(async () => (button.props["onPress"] as () => void)());
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  computer.settled.clear();
  computer.sent.length = 0;
  computer.stopped = false;
});
afterEach(() => void vi.useRealTimers());

it("shows the longest wait whole, and what cannot be answered now behind the others", async () => {
  const deck = await home([waiting("away", 1, true), waiting("iris", 2), waiting("nova", 3)]);
  expect(deck.cards()).toEqual(["Review r1: Task of iris"]);
  await deck.press("away, Computer offline, Task of away");
  expect(deck.cards()).toEqual(["Review r1: Task of away"]);
  expect(deck.text()).toContain("Computer offline");
});

it("holds an answer for five seconds while the next card moves up, and Undo takes it back", async () => {
  const deck = await home([waiting("iris", 1), waiting("nova", 2)]);
  await deck.press("Accept");
  expect(deck.cards()).toEqual(["Review r1: Task of nova"]);
  await act(async () => vi.advanceTimersByTime(4_900));
  await deck.press("Undo");
  expect(deck.cards()).toEqual(["Review r1: Task of iris"]);
  await act(async () => vi.advanceTimersByTime(60_000));
  expect(computer.sent).toEqual([]);

  await deck.press("Accept");
  await act(async () => vi.advanceTimersByTime(5_000));
  expect(computer.sent).toEqual([["task-iris", "accept"]]);
});

it("sends a held answer when the next one is given and when Home closes", async () => {
  const deck = await home([waiting("iris", 1), waiting("nova", 2)]);
  await deck.press("Accept");
  await deck.press("Accept");
  await act(async () => vi.advanceTimersByTime(1));
  expect(computer.sent).toEqual([["task-iris", "accept"]]);
  await deck.close();
  expect(computer.sent).toEqual([
    ["task-iris", "accept"],
    ["task-nova", "accept"],
  ]);
});

it("Later puts a card at the end, and Open chat leads to its Bot", async () => {
  const deck = await home([waiting("iris", 1), waiting("nova", 2)]);
  await deck.press("Later");
  expect(deck.cards()).toEqual(["Review r1: Task of nova"]);
  await deck.press("Open chat");
  expect(deck.opened).toHaveBeenCalledWith({ environmentId: "env", botId: "nova" });
});

it("says that the card in front was answered elsewhere, and leaves the next one to a press", async () => {
  const deck = await home([waiting("iris", 1), waiting("nova", 2)]);
  computer.settled.set("iris", "elsewhere");
  await deck.show([waiting("nova", 2)]);
  expect(deck.cards()).toEqual([]);
  expect(deck.text()).toContain("Accepted r1");
  expect(deck.text()).toContain("Answered elsewhere");
  await deck.press("nova, Review, Task of nova");
  expect(deck.cards()).toEqual(["Review r1: Task of nova"]);
});

it("shows that a Guardrail waits, and leads to the conversation to decide it", async () => {
  computer.stopped = true;
  const deck = await home([waiting("iris", 1)]);
  expect(deck.text()).toContain("Allow this command?");
  await expect(deck.press("Approve")).rejects.toThrow("No button");
  await deck.press("Review");
  expect(deck.opened).toHaveBeenCalledWith({ environmentId: "env", botId: "iris" });
});
