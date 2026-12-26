import type { CoreTerminalRef, LocalTask } from "@sigo/bots/contract";
import { botQueryKeys, useLocalTaskCards } from "@sigo/bots/headless";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { createRoot, type TestInstance } from "test-renderer";
import { expect, it, vi } from "vitest";

import { noLocalTasks } from "../test/no-local-tasks.ts";
import { BotLocalTaskCards } from "./bot-local-task-cards.tsx";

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

function textOf(node: TestInstance): string {
  return node.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");
}

/** A phone that has read `tasks`, whose computer never answers. */
function showCards(tasks: readonly LocalTask[], { offline = false } = {}) {
  const sent: unknown[] = [];
  const opened: CoreTerminalRef[] = [];
  const shown = vi.fn();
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
  queries.setQueryData(botQueryKeys.localTasks("env", "iris"), tasks);
  function Cards() {
    const local = useLocalTaskCards(
      target,
      "iris",
      { live: false, offline, computer: { kind: "own", name: "Studio" }, now: 62_000 },
      () => "click",
    );
    return (
      <BotLocalTaskCards
        botName="Iris"
        tasks={{ ...local, target, hasTerminal: ({ terminalId }) => terminalId === "term" }}
        onOpenTerminal={(terminal) => opened.push(terminal)}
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
