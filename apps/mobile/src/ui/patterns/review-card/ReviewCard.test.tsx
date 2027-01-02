import type { FailedQuestionView, ReviewStateView, ReviewView } from "@sigo/bots/contract";
import { act, type ReactElement } from "react";
import { createRoot, type TestInstance } from "test-renderer";
import { expect, it, vi } from "vitest";

import { FailedQuestionCard } from "./FailedQuestionCard.tsx";
import { LeftoverChangesCard } from "./LeftoverChangesCard.tsx";
import { ReviewCard } from "./ReviewCard.tsx";
import { ReviewChanges } from "./ReviewChanges.tsx";

vi.mock("react-native", async () => {
  const { createElement } = await import("react");
  return {
    FlatList: (props: {
      data: unknown[];
      renderItem: (row: { item: unknown; index: number }) => ReactElement;
    }) =>
      createElement(
        "FlatList",
        {},
        ...props.data.map((item, index) => props.renderItem({ item, index })),
      ),
    Image: "Image",
    Pressable: "Pressable",
    useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1, scale: 3 }),
    StyleSheet: { hairlineWidth: 0.5 },
    Text: "Text",
    TextInput: "TextInput",
    View: "View",
  };
});
const clipboard = vi.hoisted(() => ({ setStringAsync: vi.fn(async () => true) }));
vi.mock("expo-clipboard", () => clipboard);
vi.mock("react-native-reanimated", async () =>
  (await import("../../../test/reanimated.ts")).createReanimatedMock(),
);
vi.mock("react-native-svg", () => ({ default: "Svg", Circle: "Circle", Path: "Path" }));
vi.mock("../../primitives/icon/Icon.tsx", () => ({ Icon: "Icon" }));
vi.mock("../../primitives/bot-avatar/BotAvatar.tsx", () => ({ BotAvatar: "BotAvatar" }));
vi.mock("../../primitives/button/Button.tsx", async () => {
  const { createElement } = await import("react");
  return {
    Button: ({ children, ...props }: { children: string }) =>
      createElement("Button", props, createElement("Text", {}, children)),
  };
});
vi.mock("../../primitives/skeleton/Skeleton.tsx", () => ({ Skeleton: "Skeleton" }));
vi.mock("../../../platform/theme/useThemeColors.ts", () => ({
  useThemeColors: () => new Proxy({}, { get: (_, key) => String(key) }),
}));
vi.mock("../../../platform/theme/themeState.ts", () => ({ useMobilePlatform: () => "ios" }));

const IDLE: ReviewStateView = { state: "open", delivery: { state: "idle" } };
const OFFLINE = {
  state: "offline",
  computer: { kind: "own", name: "Studio" },
  readAgo: "4 minutes",
} as const;

const FILES = {
  kind: "files",
  fileCount: 1,
  added: 2,
  removed: 1,
  paths: ["src/pay.tsx"],
} as const;

function review(state: ReviewStateView = IDLE): ReviewView {
  return {
    taskTitle: "Fix Safari pay click",
    revision: 1,
    waiting: "18m",
    agentSummary: "Safari held the click back.",
    checklist: [{ id: "a", text: "VoiceOver reads the price", verdict: "not_verified" }],
    changes: FILES,
    pictures: [],
    review: state,
  };
}

function render(node: ReactElement) {
  const root = createRoot({ textComponentTypes: ["Text"] });
  act(() => root.render(node));
  return root;
}
function textOf(node: TestInstance): string {
  return node.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");
}
function button(container: TestInstance, name: string): TestInstance {
  const found = container.queryAll(
    (node) =>
      (node.type === "Button" || node.type === "Pressable") &&
      (node.props.accessibilityLabel ?? textOf(node)) === name,
  )[0];
  if (!found) throw new Error(`No button "${name}"`);
  return found;
}
function press(container: TestInstance, name: string) {
  const target = button(container, name);
  if (target.props.disabled) throw new Error(`"${name}" is disabled`);
  act(() => target.props.onPress());
}
function write(container: TestInstance, text: string) {
  const field = container.queryAll((node) => node.type === "TextInput")[0];
  act(() => field?.props.onChangeText(text));
}

it("accepts a Review, and asks for changes with trimmed words", () => {
  const onAnswer = vi.fn();
  const { container } = render(
    <ReviewCard
      review={review()}
      botName="Iris"
      place={{ kind: "chat" }}
      onAnswer={onAnswer}
      onOpenChanges={vi.fn()}
    />,
  );
  expect(textOf(container)).toContain("0 of 1 checked");
  press(container, "Accept");
  expect(onAnswer).toHaveBeenLastCalledWith({ kind: "accept" });
  press(container, "Request changes\u2026");
  expect(button(container, "Request changes").props.disabled).toBe(true);
  write(container, "  Show the total.  ");
  press(container, "Request changes");
  expect(onAnswer).toHaveBeenLastCalledWith({
    kind: "request_changes",
    feedback: "Show the total.",
  });
});

it("says whose changes they may be", () => {
  const note = "Your own edits since then may be among them.";
  const { container } = render(
    <ReviewCard
      review={{ ...review(), changes: { ...FILES, note } }}
      botName="Iris"
      place={{ kind: "chat" }}
      onAnswer={vi.fn()}
      onOpenChanges={vi.fn()}
    />,
  );
  expect(textOf(container)).toContain(note);
});

it("cannot be answered while the computer is offline, and Home still leads to the chat", () => {
  const onOpenChat = vi.fn();
  const { container } = render(
    <ReviewCard
      review={review(OFFLINE)}
      botName="Iris"
      place={{
        kind: "home",
        bot: { name: "Iris", avatar: { seed: 1, tone: 1 } },
        computer: { kind: "own", name: "Studio" },
        onOpenChat,
        onLater: vi.fn(),
      }}
      onAnswer={vi.fn()}
      onOpenChanges={vi.fn()}
    />,
  );
  for (const name of ["Accept", "Request changes\u2026", "View all changes: 1 file changed"])
    expect(button(container, name).props.disabled).toBe(true);
  expect(textOf(container)).toContain("Computer offline");
  press(container, "Open chat");
  expect(onOpenChat).toHaveBeenCalledOnce();
});

it("an accepted Review is one line that opens the card without its buttons", () => {
  const { container } = render(
    <ReviewCard
      review={review({ state: "accepted", when: "2m" })}
      botName="Iris"
      place={{ kind: "chat" }}
      onAnswer={vi.fn()}
      onOpenChanges={vi.fn()}
    />,
  );
  expect(textOf(container)).not.toContain("VoiceOver reads the price");
  const line = container.queryAll((node) => node.props.accessibilityState?.expanded === false)[0];
  act(() => line?.props.onPress());
  expect(textOf(container)).toContain("VoiceOver reads the price");
  expect(container.queryAll((node) => node.type === "Button")).toHaveLength(0);
});

it("an accepted result on no branch says where it is, and copies the path", async () => {
  const folder = "/Users/ada/.sigo-host/worktrees/login";
  const { container } = render(
    <ReviewCard
      review={{
        ...review({ state: "accepted", when: "2m" }),
        resultPlace: { text: `The result is in ${folder}`, copy: { what: "path", value: folder } },
      }}
      botName="Iris"
      place={{ kind: "chat" }}
      onAnswer={vi.fn()}
      onOpenChanges={vi.fn()}
    />,
  );
  expect(textOf(container)).toContain(`The result is in ${folder}`);
  await act(async () => press(container, "Copy path"));
  expect(clipboard.setStringAsync).toHaveBeenCalledWith(folder);
  expect(textOf(container)).toContain("Copied");
});

it("a failed Question asks once before it cancels the Task", () => {
  const onAnswer = vi.fn();
  const question: FailedQuestionView = {
    cause: { kind: "lost", taskTitle: "Remove the old payment code", tries: 2 },
    waiting: "4m",
    state: { state: "open", delivery: { state: "idle" } },
  };
  const { container } = render(
    <FailedQuestionCard
      question={question}
      botName="Iris"
      place={{ kind: "chat" }}
      onAnswer={onAnswer}
    />,
  );
  press(container, "Cancel Task\u2026");
  expect(onAnswer).not.toHaveBeenCalled();
  press(container, "Cancel Task");
  expect(onAnswer).toHaveBeenCalledWith({ kind: "cancel_task" });
});

it("deletes the changes left after Accept only after a second press", () => {
  const onAnswer = vi.fn();
  const { container } = render(
    <LeftoverChangesCard
      place={{ kind: "chat" }}
      leftover={{
        revision: 1,
        directory: "/tmp/w",
        fileCount: 1,
        missing: [],
        canDiscard: true,
        files: [{ path: "src/pay.tsx", lines: { added: 1, removed: 0 } }],
        state: { state: "open", delivery: { state: "idle" } },
      }}
      onAnswer={onAnswer}
    />,
  );
  press(container, "Discard changes\u2026");
  expect(onAnswer).not.toHaveBeenCalled();
  press(container, "Discard changes");
  expect(onAnswer).toHaveBeenCalledWith({ kind: "discard" });
});

it("says what happened to a file, and shows the lines that it left out", () => {
  const onShowFile = vi.fn();
  const { container } = render(
    <ReviewChanges
      diff={{
        state: "ready",
        added: 1,
        removed: 0,
        fileCount: 1,
        files: [
          {
            path: "src/pay.tsx",
            fact: "Renamed from src/old.tsx",
            kind: "lines",
            added: 1,
            removed: 0,
            cutLines: 45,
            hunks: [],
          },
        ],
      }}
      onClose={vi.fn()}
      onShowFile={onShowFile}
    />,
  );
  expect(textOf(container)).toContain("Renamed from src/old.tsx");
  expect(textOf(container)).toContain("45 more lines");
  press(container, "Show it");
  expect(onShowFile).toHaveBeenCalledExactlyOnceWith("src/pay.tsx");
});

it("shows the lines of the diff, reads a long file on request, and closes after a failed read", () => {
  const onShowFile = vi.fn();
  const onClose = vi.fn();
  const ready = render(
    <ReviewChanges
      diff={{
        state: "ready",
        added: 7,
        removed: 26,
        fileCount: 2,
        files: [
          {
            path: "src/pay.tsx",
            kind: "lines",
            added: 1,
            removed: 0,
            cutLines: 0,
            hunks: [
              {
                header: "@@ -0,0 +1 @@",
                oldStart: 0,
                oldLines: 0,
                newStart: 1,
                newLines: 1,
                lines: [{ kind: "add", oldLine: null, newLine: 1, text: "const pay = 1;" }],
              },
            ],
          },
          { path: "pnpm-lock.yaml", kind: "long", added: 6, removed: 26, reading: false },
        ],
      }}
      onClose={onClose}
      onShowFile={onShowFile}
    />,
  );
  expect(textOf(ready.container)).toContain("const pay = 1;");
  press(ready.container, "Show it");
  expect(onShowFile).toHaveBeenCalledWith("pnpm-lock.yaml");

  const failed = render(
    <ReviewChanges
      diff={{ state: "failed", reason: "Studio did not reply." }}
      onClose={onClose}
      onShowFile={onShowFile}
    />,
  );
  expect(textOf(failed.container)).toContain(
    "The changes could not be read. Studio did not reply.",
  );
  press(failed.container, "Close");
  expect(onClose).toHaveBeenCalledOnce();
});

it("does not ask to look before accepting a result that a newer one replaced", () => {
  const { container } = render(
    <ReviewCard
      review={{
        ...review({ state: "superseded", by: 2, onScreen: true, when: "2m", elsewhere: false }),
        changes: { kind: "not_captured" },
      }}
      botName="Iris"
      place={{ kind: "chat" }}
      onAnswer={vi.fn()}
      onOpenChanges={vi.fn()}
    />,
  );
  expect(textOf(container)).toContain("There is a newer result");
  expect(textOf(container)).not.toContain("before you accept");
});
