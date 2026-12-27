import type { CoreTerminalRef, LocalTask } from "@sigo/bots/contract";
import { botQueryKeys, useLocalTaskCards, type LivePreviewTarget } from "@sigo/bots/headless";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, createRef, type ReactNode } from "react";
import { createRoot, type TestInstance } from "test-renderer";
import { expect, it, vi } from "vitest";

import { noLocalTasks } from "../test/no-local-tasks.ts";
import { NEW_CARD_MS } from "../ui/patterns/request-card/useChatAnswer.ts";
import { BotLocalTaskCards, type LocalTaskCardsHandle } from "./bot-local-task-cards.tsx";

vi.mock("react-native", async () => {
  const { createElement } = await import("react");
  return {
    FlatList: (props: {
      data: unknown[];
      ListHeaderComponent: ReactNode;
      renderItem: (row: { item: unknown }) => ReactNode;
    }) =>
      createElement(
        "FlatList",
        {},
        props.ListHeaderComponent,
        ...props.data.map((item) => props.renderItem({ item })),
      ),
    Image: "Image",
    Pressable: "Pressable",
    ScrollView: "ScrollView",
    StyleSheet: { hairlineWidth: 0.5 },
    Text: "Text",
    TextInput: "TextInput",
    View: "View",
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
vi.mock("../ui/index.ts", async () => await import("../ui/primitives/button/Button.tsx"));
vi.mock("../platform/theme/useThemeColors.ts", () => ({
  useThemeColors: () => new Proxy({}, { get: (_, key) => String(key) }),
}));
vi.mock("../platform/theme/themeState.ts", () => ({ useMobilePlatform: () => "ios" }));
vi.mock("../page-header/page-stack.tsx", () => ({ PageStack: "PageStack" }));
vi.mock("../page-header/screen-modal.tsx", () => ({ ScreenModal: "ScreenModal" }));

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
const failure: LocalTask = {
  ...review,
  attempts: [
    { ...attempt, state: "lost", failure: "not_started", endingNote: "Could not start codex" },
  ],
  revisions: [],
  openDecisions: [{ kind: "failure", attemptId: "a1" }],
};

const question: LocalTask["agentRequests"][number] = {
  id: "q1",
  attemptId: "a1",
  kind: "question",
  state: "waits_for_owner",
  about: "",
  command: "",
  files: [],
  questions: [
    {
      text: "Which color?",
      several: false,
      options: [
        { label: "Red", description: "" },
        { label: "Blue", description: "" },
      ],
      ownWords: true,
    },
    {
      text: "Which sizes?",
      several: true,
      options: [
        { label: "S", description: "" },
        { label: "M", description: "" },
      ],
      ownWords: false,
    },
  ],
  canApprove: false,
  answeredByBot: false,
  answer: "",
  correction: "",
  correctionWaiting: false,
  askedAt: 2000,
  cut: false,
};
const asking: LocalTask = {
  ...review,
  attempts: [{ ...attempt, state: "running" }],
  revisions: [],
  openDecisions: [{ kind: "question", requestId: "q1" }],
  agentRequests: [question],
};

function textOf(node: TestInstance): string {
  return node.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");
}

/** A phone that has read `tasks`, whose computer never answers. */
function showCards(
  tasks: readonly LocalTask[],
  {
    live = false,
    offline = false,
    linkedTask,
  }: { live?: boolean; offline?: boolean; linkedTask?: string } = {},
) {
  const sent: unknown[] = [];
  const opened: CoreTerminalRef[] = [];
  const previews: LivePreviewTarget[] = [];
  const shown = vi.fn();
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
  function Cards() {
    const local = useLocalTaskCards(
      target,
      "iris",
      { live, offline, computer: { kind: "own", name: "Studio" }, now: 62_000 },
      () => "click",
    );
    return (
      <BotLocalTaskCards
        ref={handle}
        botName="Iris"
        linkedTask={linkedTask}
        tasks={{ ...local, target, hasTerminal: ({ terminalId }) => terminalId === "term" }}
        onOpenTerminal={(terminal) => opened.push(terminal)}
        onOpenPreview={(target) => previews.push(target)}
        onShowCard={shown}
      />
    );
  }
  const root = createRoot({ textComponentTypes: ["Text"] });
  act(() =>
    root.render(
      <QueryClientProvider client={queries}>
        <Cards />
      </QueryClientProvider>,
    ),
  );
  const { container } = root;
  function button(name: string) {
    const found = container.queryAll(
      (node) =>
        (node.type === "Button" || node.type === "Pressable") &&
        (node.props.accessibilityLabel ?? textOf(node)) === name,
    )[0];
    if (!found) throw new Error(`No button ${name}`);
    return found;
  }
  return {
    sent,
    opened,
    previews,
    handle,
    shown,
    container,
    button,
    text: () => textOf(container),
    press: (name: string) =>
      act(async () => {
        button(name).props.onPress();
        await new Promise((resolve) => setTimeout(resolve, 20));
      }),
    write(text: string) {
      act(() =>
        container.queryAll(({ type }) => type === "TextInput")[0]?.props.onChangeText(text),
      );
    },
  };
}

it("shows a result with what was found, as the words of the agent, and accepts it", async () => {
  const card = showCards([review]);
  expect(card.text()).toContain("Fixed **it**");
  expect(card.text()).toContain("Safari works");
  await card.press("Open terminal");
  expect(card.opened).toEqual([{ coreId: "core", terminalId: "term" }]);
  await card.press("Accept");
  expect(card.sent).toEqual([
    { method: "AcceptDelivery", taskId: "t1", revision: 1, operationId: "click" },
  ]);
  expect(card.button("Accepting\u2026").props.disabled).toBe(true);
});

it("opens the changes as a page of their own", async () => {
  const card = showCards([review]);
  await card.press("View all changes");
  const page = card.container.queryAll(({ type }) => type === "ScreenModal")[0];
  await act(() => vi.waitFor(() => expect(page && textOf(page)).toContain("fixed **it**")));
  const [bar] = card.container.queryAll(({ type }) => type === "PageStack");
  act(() => bar?.props.header.left[0].onPress());
  expect(card.container.queryAll(({ type }) => type === "ScreenModal")).toHaveLength(0);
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
  await card.press("Open preview");
  expect(card.previews).toEqual([{ attemptId: "a1", preview }]);
});

it("reveals the linked revision once its layout is known", () => {
  const card = showCards([review], { linkedTask: "t1:r1" });
  const [all, one] = card.container.queryAll(({ props }) => props.onLayout !== undefined);
  expect(card.shown).not.toHaveBeenCalled();
  act(() => one?.props.onLayout({ nativeEvent: { layout: { y: 120 } } }));
  act(() => all?.props.onLayout({ nativeEvent: { layout: { height: 500 } } }));
  expect(card.shown).toHaveBeenCalledExactlyOnceWith(380);
  expect(one?.props.className).toContain("border-accent");
});

it("scrolls to the card of a Task that Bot home names", () => {
  const card = showCards([review]);
  const [all, one] = card.container.queryAll(({ props }) => props.onLayout !== undefined);
  act(() => all?.props.onLayout({ nativeEvent: { layout: { height: 500 } } }));
  act(() => one?.props.onLayout({ nativeEvent: { layout: { y: 120 } } }));
  card.handle.current?.showTask("t1");
  expect(card.shown).toHaveBeenCalledExactlyOnceWith(380);
});

it("asks for changes in words", async () => {
  const card = showCards([review]);
  await card.press("Request changes\u2026");
  card.write(" Add a test. ");
  await card.press("Request changes");
  expect(card.sent).toMatchObject([{ method: "RequestDeliveryChanges", feedback: "Add a test." }]);
});

it("takes no answer while the computer is offline", () => {
  const card = showCards([review], { offline: true });
  expect(card.text()).toContain("Computer offline");
  expect(card.button("Accept").props.disabled).toBe(true);
});

it("leads from an old result to the newer one", async () => {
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
  // It was not on the screen when r2 came, so it is a line.
  expect(card.container.queryAll(({ props }) => props.testID === "review-card")).toHaveLength(1);
  expect(card.text()).toContain("Superseded by r2");
});

it("shows why work failed and starts it again", async () => {
  const card = showCards([failure]);
  expect(card.text()).toContain("Could not start codex");
  await card.press("Try again");
  expect(card.sent).toMatchObject([
    { method: "AnswerTaskFailure", taskId: "t1", attemptId: "a1", restart: true },
  ]);
});

it("says when the agent of a Task waits for a place", () => {
  const card = showCards(
    [{ ...review, attempts: [{ ...attempt, state: "queued" }], revisions: [], openDecisions: [] }],
    { live: true },
  );
  expect(card.text()).toContain("Queued \u00b7 Starts when another agent is finished");
});

it("leads to the terminal where the owner's text holds the agent up", async () => {
  const terminal = { coreId: "core", terminalId: "term" };
  const held = {
    ...attempt,
    state: "running",
    messageWaits: "unsent_text",
    botTerminal: terminal,
  } as const;
  const cards = (attempts: LocalTask["attempts"]) =>
    showCards([{ ...review, attempts, revisions: [], openDecisions: [] }], { live: true });
  const card = cards([held]);
  expect(card.text()).toContain("Send or clear it, and the agent goes on");
  await card.press("Open terminal");
  expect(card.opened).toEqual([terminal]);
  // A terminal that is gone cannot be opened.
  const gone = cards([{ ...held, botTerminal: { ...terminal, terminalId: "gone" } }]);
  expect(gone.text()).not.toContain("Open terminal");
});

/** A new card takes no tap at first, so a tap meant for what was there before is lost. */
const shownLongEnough = () => act(() => new Promise((done) => setTimeout(done, NEW_CARD_MS + 20)));

it("asks the questions of an agent one by one and sends the answers together", async () => {
  const card = showCards([asking]);
  expect(card.text()).toContain("Question 1 of 2");
  expect(card.button("Red").props.disabled).toBe(true);
  await shownLongEnough();
  await card.press("Red");
  expect(card.text()).toContain("Question 2 of 2");
  await shownLongEnough();
  await card.press("M");
  expect(card.sent).toEqual([]);
  await card.press("Send 1");
  expect(card.sent).toMatchObject([
    {
      method: "AnswerAgentRequest",
      requestId: "q1",
      answers: [{ options: [0] }, { options: [1] }],
    },
  ]);
});

it("shows what a Guardrail stopped and approves it for this one time", async () => {
  const card = showCards([
    {
      ...asking,
      openDecisions: [{ kind: "guardrail", requestId: "q1" }],
      agentRequests: [
        {
          ...question,
          kind: "permission",
          command: "git push origin main",
          guardrail: "Merge to main",
          canApprove: true,
        },
      ],
    },
  ]);
  expect(card.text()).toContain("git push origin main");
  expect(card.text()).toContain("Merge to main: always asks you first.");
  await card.press("Approve");
  expect(card.sent).toMatchObject([
    { method: "DecideAgentGuardrail", requestId: "q1", approve: true },
  ]);
});

it("corrects an answer of the Bot", async () => {
  const answered = { ...question, state: "answered", answeredByBot: true, answer: "Red" } as const;
  const card = showCards([{ ...asking, openDecisions: [], agentRequests: [answered] }]);
  expect(card.text()).toContain("Iris answered: Red");
  await card.press("Correct the answer to: Which color?");
  card.write("Use blue.");
  await card.press("Send");
  expect(card.sent).toMatchObject([
    { method: "CorrectAgentAnswer", requestId: "q1", text: "Use blue." },
  ]);
});
