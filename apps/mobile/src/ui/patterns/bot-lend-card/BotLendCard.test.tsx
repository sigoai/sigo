import type { LendTaskView, OpenProposalView } from "@sigo/bots/contract";
import { act, createElement } from "react";
import { createRoot } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

import { byTestID, shows, textOf } from "../../../test/chat-harness.ts";

vi.mock("react-native", () => ({
  Pressable: "Pressable",
  Text: "Text",
  TextInput: "TextInput",
  View: "View",
}));
vi.mock("react-native-reanimated", async () =>
  (await import("../../../test/reanimated.ts")).createReanimatedMock(),
);
vi.mock("react-native-svg", () => ({ default: "Svg", Circle: "Circle", Path: "Path" }));
vi.mock("../../../platform/theme/useThemeColors.ts", () => ({ useThemeColors: () => ({}) }));
vi.mock("../../../platform/theme/themeState.ts", () => ({ useMobilePlatform: () => "ios" }));
vi.mock("../../primitives/bot-avatar/BotAvatar.tsx", () => ({ BotAvatar: "BotAvatar" }));
vi.mock("../../primitives/agent-mark/AgentMark.tsx", () => ({ AgentMark: "AgentMark" }));
vi.mock("../../primitives/button/Button.tsx", () => ({ Button: "Button" }));
vi.mock("../../primitives/icon/Icon.tsx", () => ({ Icon: "Icon" }));
vi.mock("../../primitives/input/Input.tsx", () => ({ Input: "Input" }));
vi.mock("../../primitives/working-text/WorkingText.tsx", () => ({ WorkingText: "WorkingText" }));

import { LendProposalCard, LendTaskCard } from "./BotLendCard.tsx";

const terminal = { coreId: "core", terminalId: "t1" };
const proposal: OpenProposalView = {
  kind: "pick",
  title: "Which one should I look after?",
  about: "Nothing is lent before you press Lend.",
  rows: [
    { key: "a", terminal, title: "SIGO-13 wrap-up", agent: "claude", place: "sigo", off: false },
    {
      key: "b",
      terminal: { coreId: "core", terminalId: "t2" },
      title: "Flaky test",
      agent: "codex",
      place: "sigo",
      problem: "A Bot looks after it already.",
      off: true,
    },
  ],
};
const task: LendTaskView = {
  phase: "written",
  what: "Task from SIGO-13 wrap-up",
  time: "2m",
  title: "Finish the wrap-up",
  about: "Close what is open.",
  checks: ["Tests pass"],
  says: "I look after it now.",
  version: 3,
};

function open(node: Parameters<ReturnType<typeof createRoot>["render"]>[0]) {
  const root = createRoot({ textComponentTypes: ["Text", "Button", "WorkingText"] });
  act(() => root.render(node));
  return root;
}
const handlers = () => ({
  onSave: vi.fn(async () => "conflict" as const),
  onTakeBack: vi.fn(),
  onOpenTerminal: vi.fn(),
  onLendAgain: vi.fn(),
  onCancelTask: vi.fn(),
});

describe("the terminals a Bot offers", () => {
  it("lends the one that is pressed, and no other", () => {
    const onLend = vi.fn();
    const root = open(
      createElement(LendProposalCard, {
        view: proposal,
        onLend,
        onDismiss: vi.fn(),
        onNewTerminal: vi.fn(),
      }),
    );
    expect(onLend).not.toHaveBeenCalled();
    expect(byTestID(root, "bot-lend-row-t2").props.disabled).toBe(true);
    act(() => byTestID(root, "bot-lend-row-t1").props.onPress());
    expect(onLend).toHaveBeenCalledExactlyOnceWith(terminal);
  });
});

describe("the Task of a Lent terminal", () => {
  it("keeps the words of the person when the Task changed meanwhile", async () => {
    const on = handlers();
    const root = open(createElement(LendTaskCard, { view: task, ...on }));
    act(() => byTestID(root, "bot-lend-edit").props.onPress());
    act(() => byTestID(root, "bot-lend-title").props.onChangeText("Mine"));
    act(() => root.render(createElement(LendTaskCard, { view: { ...task, version: 4 }, ...on })));
    await act(async () => byTestID(root, "bot-lend-save").props.onPress());
    expect(on.onSave).toHaveBeenLastCalledWith(
      expect.objectContaining({ version: 3, title: "Mine", checks: ["Tests pass"] }),
    );
    expect(textOf(byTestID(root, "bot-lend-problem"))).toContain("Your text is still here");
    await act(async () => byTestID(root, "bot-lend-save").props.onPress());
    expect(on.onSave).toHaveBeenLastCalledWith(
      expect.objectContaining({ version: 4, title: "Mine" }),
    );
  });

  it("changes nothing while the computer is offline, but still opens the terminal", () => {
    const on = handlers();
    const root = open(
      createElement(LendTaskCard, { view: { ...task, offline: "Mac is offline." }, ...on }),
    );
    expect(byTestID(root, "bot-lend-take-back").props.disabled).toBe(true);
    act(() => byTestID(root, "bot-lend-open-terminal").props.onPress());
    expect(on.onOpenTerminal).toHaveBeenCalledOnce();
    expect(shows(root, "bot-lend-again")).toBe(false);
  });
});
