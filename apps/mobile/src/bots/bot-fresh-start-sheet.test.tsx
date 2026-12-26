import type { BotSummary } from "@sigo/bots/contract";
import type { FreshStart } from "@sigo/bots/headless";
import { act, createElement } from "react";
import { createRoot } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({
  Pressable: "Pressable",
  Text: "Text",
  View: "View",
}));
vi.mock("../platform/theme/useThemeColors.ts", () => ({ useThemeColors: () => ({}) }));
const sheet = vi.hoisted(() => ({
  present: vi.fn(async () => undefined),
  cancel: vi.fn(),
}));
vi.mock("../ui/index.ts", () => ({
  Button: "Button",
  Callout: "Callout",
  Icon: "Icon",
  Sheet: "Sheet",
  SheetHeader: "SheetHeader",
  Toggle: "Toggle",
  useSheet: () => sheet,
}));

import { BotHomeSettings } from "./bot-home-settings.tsx";

const bot = {
  id: "iris",
  name: "Iris",
  status: "active",
  autonomyLevel: "routine_questions",
  guardrails: [],
} as unknown as BotSummary;

const ready: FreshStart = {
  pending: false,
  problem: null,
  waiting: false,
  reset: vi.fn(),
  start: vi.fn(),
};

function setup(state: Partial<FreshStart> = {}) {
  const root = createRoot({ textComponentTypes: ["Text", "Button", "Callout"] });
  const onFreshStarted = vi.fn();
  const update = (next: Partial<FreshStart>) =>
    act(() =>
      root.render(
        createElement(BotHomeSettings, {
          bot,
          modelSettings: null,
          connectors: null,
          freshStart: { ...ready, ...next },
          onFreshStarted,
          onUpdateAutonomy: async () => undefined,
          onToggleGuardrail: async () => undefined,
          onTogglePause: async () => undefined,
          onDeleteBot: async () => undefined,
        }),
      ),
    );
  update(state);
  const find = (id: string) =>
    root.container.queryAll((node) => node.props.testID === id)[0] ?? null;
  const get = (id: string) => {
    const node = find(id);
    if (!node) throw new Error(`Missing testID=${id}`);
    return node;
  };
  return { update, find, get, onFreshStarted };
}

describe("Start fresh in Bot settings (IOSBotChat fresh)", () => {
  it("asks first, with what the Bot forgets and what stays", () => {
    const reset = vi.fn();
    const start = vi.fn();
    const { get, find, onFreshStarted } = setup({ reset, start });
    act(() => get("bot-fresh-start-button").props.onPress());
    expect(reset).toHaveBeenCalledOnce();
    expect(sheet.present).toHaveBeenCalledOnce();
    expect(start).not.toHaveBeenCalled();
    expect(get("bot-fresh-start-text").props.children).toBe(
      "Iris forgets this conversation for good, but you still see the messages, and its SOUL.md, MEMORY.md, skills and tasks stay as they are.",
    );
    expect(find("bot-fresh-start-problem")).toBeNull();

    act(() => get("bot-fresh-start-confirm").props.onPress());
    expect(start).toHaveBeenCalledOnce();
    act(() => start.mock.calls[0]?.[0]());
    expect(sheet.cancel).toHaveBeenCalledOnce();
    expect(onFreshStarted).toHaveBeenCalledOnce();
  });

  it.each([
    ["answering", "Iris is still answering. Wait until it is done, or stop it."],
    ["deciding", "Iris is waiting for your decision. Approve or decline its request first."],
    ["offline", "The computer that runs Iris is not connected. Start fresh when it is back."],
  ] as const)("waits while %s, and goes on by itself", (problem, text) => {
    const { get, find, update } = setup({ waiting: true, problem });
    expect(get("bot-fresh-start-problem").props).toMatchObject({ tone: "neutral", children: text });
    expect(get("bot-fresh-start-confirm").props.disabled).toBe(true);
    update({});
    expect(find("bot-fresh-start-problem")).toBeNull();
    expect(get("bot-fresh-start-confirm").props.disabled).toBe(false);
  });

  it.each([
    ["outdated", "Update Sigo on the computer that runs Iris first, then try again."],
    [
      "unconfirmed",
      "The computer that runs Iris did not confirm it. Check the connection and try again.",
    ],
  ] as const)("after a try that ended %s it can be tried again", (problem, text) => {
    const { get } = setup({ problem });
    expect(get("bot-fresh-start-problem").props).toMatchObject({
      tone: "destructive",
      alert: true,
      children: text,
    });
    expect(get("bot-fresh-start-confirm").props).toMatchObject({
      disabled: false,
      children: "Try again",
    });
  });

  it("shows that it is starting", () => {
    const { get } = setup({ pending: true });
    expect(get("bot-fresh-start-confirm").props.loading).toBe(true);
  });
});
