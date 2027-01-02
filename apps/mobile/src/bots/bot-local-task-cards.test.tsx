import { createBotConversationStore } from "@sigo/bots/client";
import { localTaskHome, type LocalTask } from "@sigo/bots/contract";
import { botQueryKeys, useLocalTaskCards, type LivePreviewTarget } from "@sigo/bots/headless";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, createRef, type ReactNode } from "react";
import { expect, it, vi } from "vitest";

import { localTask, sampleBot } from "../test/bot-chat.tsx";
import { press, render, textOf } from "../test/chat-harness.ts";
import { noLocalTasks } from "../test/no-local-tasks.ts";
import { BotLocalTaskCards, type LocalTaskCardsHandle } from "./bot-local-task-cards.tsx";
import { LocalTaskView } from "./local-task-view.tsx";

vi.mock("../environment/device-label.ts", () => ({
  mobileDeviceLabel: () => ({ name: "iPhone", kind: "phone" }),
}));
vi.mock("expo-clipboard", () => ({ setStringAsync: vi.fn(async () => true) }));
vi.mock("react-native", async () => ({
  ...(await import("../test/bot-chat.tsx")).reactNativeMock(),
  FlatList: ({
    data,
    ListHeaderComponent,
    renderItem,
  }: {
    readonly data: readonly unknown[];
    readonly ListHeaderComponent: ReactNode;
    readonly renderItem: (row: { readonly item: unknown }) => ReactNode;
  }) => [ListHeaderComponent, ...data.map((item) => renderItem({ item }))],
}));
vi.mock("react-native-reanimated", async () =>
  (await import("../test/reanimated.ts")).createReanimatedMock(),
);
vi.mock("react-native-svg", async () => (await import("../test/bot-chat.tsx")).svgMock());
vi.mock("react-native-safe-area-context", async () =>
  (await import("../test/bot-chat.tsx")).safeAreaMock(),
);
vi.mock("../ui/patterns/menu/Menu.tsx", () => ({ Menu: "Menu" }));
vi.mock("../ui/index.ts", async () => (await import("../test/bot-chat.tsx")).uiMock());
vi.mock("../page-header/page-stack.tsx", () => ({ PageStack: "PageStack" }));
vi.mock("../page-header/screen-modal.tsx", () => ({ ScreenModal: "ScreenModal" }));

const STORE = createBotConversationStore("iris");

const attempt: LocalTask["attempts"][number] = {
  id: "a1",
  state: "delivered",
  origin: "dispatched",
  requirementsVersion: 1,
  createdAt: 1000,
};
const review: LocalTask = {
  id: "t1",
  botId: "iris",
  title: "Fix the login page",
  description: "",
  checklist: [],
  requirementsVersion: 1,
  state: "needs_you",
  attempts: [
    {
      ...attempt,
      lentTerminal: { coreId: "core", terminalId: "term" },
      evidence: {
        changes: {
          kind: "captured",
          files: [{ path: "login.ts", kind: "modified", lines: { added: 1, removed: 0 } }],
          totalFiles: 1,
          addedLines: 1,
          removedLines: 0,
          leftOut: [],
        },
        checks: [
          { item: "Safari works", finding: "met", basis: { kind: "file", path: "login.ts" } },
        ],
      },
    },
  ],
  revisions: [
    { number: 1, attemptId: "a1", review: "open", summary: "Fixed **it**", presentedAt: 2000 },
  ],
  openDecisions: [{ kind: "review", revision: 1 }],
  keptWorktrees: [],
  agentRequests: [],
};
/** A phone that has read `tasks`, whose computer never answers. */
function showCards(
  tasks: readonly LocalTask[],
  {
    live = false,
    offline = false,
    linked,
    onTask = false,
  }: { live?: boolean; offline?: boolean; linked?: string; onTask?: boolean } = {},
) {
  const sent: unknown[] = [];
  const previews: LivePreviewTarget[] = [];
  const calls = { onOpenTask: vi.fn(), onRequestChanges: vi.fn(), onShowCard: vi.fn() };
  const handle = createRef<LocalTaskCardsHandle>();
  const target = {
    ...noLocalTasks().target,
    rpc: createFakeRpcClient(({ method, input }) => {
      if (method === "ReadDeliveryChange")
        return { result: { case: "patch", value: "@@ -0,0 +1 @@\n+fixed **it**\n" } };
      sent.push({ method, ...input });
      return new Promise(() => undefined);
    }),
  };
  const queries = createTestQueryClient();
  queries.setQueryData(botQueryKeys.localTasks("env", "iris"), { tasks, proposals: [] });
  const { now, notStarted } = localTaskHome(tasks, { agent: "codex", now: 62_000 });
  function Cards() {
    const local = useLocalTaskCards(
      target,
      "iris",
      { live, offline, computer: { kind: "own", name: "Studio" }, now: 62_000 },
      () => "click",
    );
    const [first] = tasks;
    if (onTask && first)
      return (
        <LocalTaskView
          bot={sampleBot()}
          task={first}
          now={62_000}
          place={{
            target,
            conversation: STORE,
            cards: local.cards,
            onCorrect: local.answer,
            computer: "Studio",
            offline,
            waitsFor: { kind: "computer" },
            onTell: vi.fn(),
            onShowInChat: vi.fn(),
            openTerminal: () => undefined,
            onOpenChanges: vi.fn(),
            onOpenPreview: vi.fn(),
          }}
        />
      );
    return (
      <BotLocalTaskCards
        ref={handle}
        botName="Iris"
        linked={linked}
        rows={[...now, ...notStarted]}
        tasks={{ ...local, target }}
        onOpenPreview={(preview) => previews.push(preview)}
        onOpenOutside={vi.fn()}
        {...calls}
      />
    );
  }
  const root = render(
    <QueryClientProvider client={queries}>
      <Cards />
    </QueryClientProvider>,
  );
  const { container } = root;
  return {
    ...calls,
    sent,
    previews,
    handle,
    container,
    /** The controls with this name. */
    controls: (name: string) =>
      container.queryAll(
        (node) =>
          typeof node.props["onPress"] === "function" &&
          (node.props["accessibilityLabel"] ?? textOf(node)) === name,
      ),
    text: () => textOf(container),
    async press(name: string) {
      await press(root, name);
      // An answer on its way is told a moment later.
      await act(async () => void (await new Promise((done) => setTimeout(done, 0))));
    },
    write: (text: string) =>
      void act(() =>
        container.queryAll(({ type }) => type === "TextInput")[0]?.props["onChangeText"](text),
      ),
  };
}

it("shows a result with what was found, and accepts it", async () => {
  const card = showCards([review]);
  expect(card.text()).toContain("Safari works");
  await card.press("Accept");
  expect(card.sent).toEqual([
    { method: "AcceptDelivery", taskId: "t1", revision: 1, operationId: "click" },
  ]);
  expect(card.controls("Accepting\u2026")[0]?.props["disabled"]).toBe(true);
});

it("opens the changes as a page of their own", async () => {
  const card = showCards([review]);
  await card.press("View all changes: 1 file changed");
  const page = card.container.queryAll(({ type }) => type === "ScreenModal")[0];
  await act(() => vi.waitFor(() => expect(page && textOf(page)).toContain("fixed **it**")));
  const [bar] = card.container.queryAll(({ type }) => type === "PageStack");
  act(() => bar?.props["header"].left[0].onPress());
  expect(card.container.queryAll(({ type }) => type === "ScreenModal")).toHaveLength(0);
});

it("reveals the result that a link leads to, once its place is known", () => {
  const card = showCards([review], { linked: "t1:r1" });
  const [all, one] = card.container.queryAll(({ props }) => props["onLayout"] !== undefined);
  expect(card.onShowCard).not.toHaveBeenCalled();
  act(() => one?.props["onLayout"]({ nativeEvent: { layout: { y: 120 } } }));
  act(() => all?.props["onLayout"]({ nativeEvent: { layout: { height: 500 } } }));
  expect(card.onShowCard).toHaveBeenCalledExactlyOnceWith(380);
  expect(one?.props["className"]).toContain("border-accent");
});

it("opens the preview from a checklist item that nobody could verify", async () => {
  const preview = { title: "Login page", asleep: true };
  const [delivered] = review.attempts;
  const changes = delivered?.evidence?.changes;
  if (!delivered || !changes) throw new Error("The fixture has a result");
  const evidence = {
    changes,
    checks: [{ item: "Safari works", finding: "not_verified", note: "No Safari here" }],
    preview,
  } as const;
  const card = showCards([{ ...review, attempts: [{ ...delivered, evidence }] }]);
  await card.press("Try it: Safari works");
  expect(card.previews).toEqual([{ attemptId: "a1", preview }]);
});

it("has one row for each Task that goes on, which opens it", async () => {
  const card = showCards([localTask("work"), review]);
  await card.press("Task work. Codex is working on it");
  expect(card.onOpenTask).toHaveBeenCalledExactlyOnceWith("work");
});

it("scrolls to the result of a Task that its page names", () => {
  const card = showCards([review]);
  const [all, one] = card.container.queryAll(({ props }) => props["onLayout"] !== undefined);
  act(() => all?.props["onLayout"]({ nativeEvent: { layout: { height: 500 } } }));
  act(() => one?.props["onLayout"]({ nativeEvent: { layout: { y: 120 } } }));
  card.handle.current?.showTask("t1");
  expect(card.onShowCard).toHaveBeenCalledExactlyOnceWith(380);
});

it("leaves the words about what should change to the message field", async () => {
  const card = showCards([review]);
  await card.press("Request changes\u2026");
  expect(card.onRequestChanges).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ kind: "review", task: review }),
  );
  expect(card.sent).toEqual([]);
});

it("takes no answer while the computer is offline", () => {
  const card = showCards([review], { offline: true });
  expect(card.text()).toContain("Computer offline");
  expect(card.controls("Accept")[0]?.props["disabled"]).toBe(true);
});

it("shows only the newest result of a Task as a card", () => {
  const card = showCards([
    {
      ...review,
      attempts: [attempt, { ...attempt, id: "a2", origin: "changes_requested" }],
      revisions: [
        {
          number: 1,
          attemptId: "a1",
          review: "superseded",
          supersededBy: 2,
          summary: "Old",
          presentedAt: 2000,
        },
        { number: 2, attemptId: "a2", review: "open", summary: "New", presentedAt: 3000 },
      ],
      openDecisions: [{ kind: "review", revision: 2 }],
    },
  ]);
  // The other one was not on the screen when the newer one came, so it is a line.
  expect(card.container.queryAll(({ props }) => props["testID"] === "review-card")).toHaveLength(1);
  expect(card.controls("Accept")).toHaveLength(1);
});

it("corrects an answer of the Bot on the page of its Task", async () => {
  const answered: LocalTask["agentRequests"][number] = {
    id: "q1",
    attemptId: "a1",
    kind: "question",
    state: "answered",
    about: "",
    command: "",
    files: [],
    questions: [{ text: "Which color?", several: false, options: [], ownWords: true }],
    canApprove: false,
    answeredByBot: true,
    answer: "Red",
    correction: "",
    correctionWaiting: false,
    askedAt: 2000,
    cut: false,
  };
  const answeredTask: LocalTask = {
    ...review,
    attempts: [{ ...attempt, state: "running" }],
    revisions: [],
    openDecisions: [],
    agentRequests: [answered],
  };
  expect(showCards([answeredTask]).text()).not.toContain("answered: Red");
  const card = showCards([answeredTask], { onTask: true });
  expect(card.text()).toContain("Iris answered: Red");
  await card.press("Correct the answer to: Which color?");
  card.write("Use blue.");
  await card.press("Send");
  expect(card.sent).toMatchObject([
    { method: "CorrectAgentAnswer", requestId: "q1", text: "Use blue." },
  ]);
});
