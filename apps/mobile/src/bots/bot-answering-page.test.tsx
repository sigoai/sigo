import type { BotGuardrailRule } from "@sigo/bots/contract";
import { act } from "react";
import { createRoot } from "test-renderer";
import { expect, it, vi } from "vitest";

import { byTestID, textOf } from "../test/chat-harness.ts";
import { BotAnsweringPage, BotLimitsPage } from "./bot-answering-page.tsx";

vi.mock("react-native", () => ({ Pressable: "Pressable", Text: "Text", View: "View" }));
vi.mock("../ui/index.ts", async () => {
  const { createElement } = await import("react");
  return {
    Icon: "Icon",
    SettingsGroup: "SettingsGroup",
    SettingsRow: ({ label, sub, value, ...props }: Record<string, never>) =>
      createElement("SettingsRow", props, createElement("Text", {}, label, sub, value)),
  };
});
vi.mock("../platform/theme/useThemeColors.ts", () => ({ useThemeColors: () => ({}) }));
vi.mock("../ui/patterns/chat-thread/useChatLook.ts", () => ({ useChatLook: () => ({}) }));

const rule = (id: string, label: string, enabled: boolean) =>
  ({ id, label, enabled }) as BotGuardrailRule;

function page(changes: Partial<Parameters<typeof BotAnsweringPage>[0]> = {}) {
  const root = createRoot({ textComponentTypes: ["Text"] });
  const calls = {
    onChangeLevel: vi.fn(async () => undefined),
    onChangeGuardrails: vi.fn(async () => undefined),
    onOpenLimits: vi.fn(),
  };
  act(() =>
    root.render(
      <BotAnsweringPage
        botName="Iris"
        level="answer_for_me"
        guardrails={[]}
        {...calls}
        {...changes}
      />,
    ),
  );
  return { root, ...calls };
}

it("changes the level at the press, and goes back when it was not saved", async () => {
  const onChangeLevel = vi.fn(() => Promise.reject(new Error("offline")));
  const { root } = page({ onChangeLevel });
  const checked = () =>
    root.container
      .queryAll((node) => node.props["accessibilityRole"] === "radio")
      .map((level) => level.props["accessibilityState"].checked);
  expect(checked()).toEqual([true, false]);
  act(() => byTestID(root, "bot-answering-ask_everything").props["onPress"]());
  expect(onChangeLevel).toHaveBeenCalledWith("ask_everything");
  expect(checked()).toEqual([false, true]);
  await act(async () => undefined);
  expect(checked()).toEqual([true, false]);
  expect(textOf(root.container)).toContain("Not changed.");
});

it("can only turn a guardrail back on that an older app had turned off", async () => {
  const push = rule("push", "Push to a remote", true);
  const deploy = rule("deploy", "Deploy", false);
  const { root, onChangeGuardrails } = page({ guardrails: [push, deploy] });
  expect(textOf(root.container)).toContain("Always asks you about");
  await act(async () => byTestID(root, "bot-guardrail-on-deploy").props["onPress"]());
  expect(onChangeGuardrails).toHaveBeenCalledWith([push, { ...deploy, enabled: true }]);
  expect(
    root.container.queryAll((node) => node.props["testID"] === "bot-guardrail-on-push"),
  ).toEqual([]);
});

it("says on a page of its own what Sigo cannot make sure of", () => {
  const { root, onOpenLimits } = page();
  act(() => byTestID(root, "bot-guarantees-row").props["onPress"]());
  expect(onOpenLimits).toHaveBeenCalledOnce();
  act(() => root.render(<BotLimitsPage botName="Iris" />));
  expect(textOf(root.container)).toContain("What Sigo cannot make sure of");
});
