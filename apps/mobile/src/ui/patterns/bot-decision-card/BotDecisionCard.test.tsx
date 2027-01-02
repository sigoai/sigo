import type { BotDecisionCardView, ErrorDecisionPayload } from "@sigo/bots/contract";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  byTestID,
  drawText,
  press,
  render,
  scrollText,
  shows,
  textOf,
} from "../../../test/chat-harness.ts";
import { NEW_CARD_MS } from "../request-card/useChatAnswer.ts";
import { BotDecisionCard, type BotDecisionCardProps } from "./BotDecisionCard.tsx";

vi.mock("react-native", () => ({
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  StyleSheet: { absoluteFill: {}, create: (styles: object) => styles },
  Text: "Text",
  TextInput: "TextInput",
  View: "View",
  useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1, scale: 3 }),
}));
vi.mock("react-native-reanimated", async () =>
  (await import("../../../test/reanimated.ts")).createReanimatedMock(),
);
vi.mock("react-native-svg", () => ({ default: "Svg", Circle: "Circle", Path: "Path" }));
vi.mock("../action-menu/ActionMenu.tsx", () => ({ ActionMenu: "ActionMenu" }));
vi.mock("../../primitives/bot-avatar/BotAvatar.tsx", () => ({ BotAvatar: "BotAvatar" }));
vi.mock("../../primitives/icon/Icon.tsx", () => ({ Icon: "Icon" }));
vi.mock("../../../platform/theme/useThemeColors.ts", () => ({ useThemeColors: () => ({}) }));
vi.mock("../../../platform/theme/themeState.ts", () => ({ useMobilePlatform: () => "ios" }));

function guardrail(changes: object = {}): BotDecisionCardView {
  return {
    id: "g1",
    botId: "bot-iris",
    conversationId: "bot-iris",
    kind: "guardrail",
    status: "pending",
    version: 1,
    createdAt: 1000,
    updatedAt: 1000,
    payload: {
      title: "Add index to orders table",
      ruleId: "prod_db",
      ruleLabel: "Production writes need your approval",
      actionCommand: "psql -f migrations/0312_orders_idx.sql",
    },
    ...changes,
  };
}

function turnError(payload: Omit<ErrorDecisionPayload, "turnId">): BotDecisionCardView {
  return guardrail({ kind: "error", payload: { turnId: "turn_1", ...payload } });
}

async function show(card: BotDecisionCardView, props: Partial<BotDecisionCardProps> = {}) {
  const onAnswer = vi.fn();
  const root = render(
    <BotDecisionCard
      card={card}
      botName="Iris"
      currentDeviceLabel="iPhone"
      when="2m"
      onAnswer={onAnswer}
      {...props}
    />,
  );
  // A tap that was meant for what was here before is lost (rule A6).
  await act(async () => vi.advanceTimersByTimeAsync(NEW_CARD_MS + 20));
  return { root, onAnswer, text: () => textOf(root.container) };
}

const APPROVE = "bot-decision-card-g1-approve";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("a proposed Task", () => {
  it("names what its agent gets, whole, and why one is not there", async () => {
    const name = `receipts-${"x".repeat(120)}.csv`;
    const file = {
      id: "a",
      name,
      mediaType: "text/csv",
      size: 1_258_291,
      kind: { type: "file" },
      bytes: { state: "kept" },
      quoted: false,
    };
    const gone = {
      ...file,
      id: "b",
      name: "old.csv",
      bytes: { state: "removed", reason: "by_owner" },
    };
    const proposal = guardrail({
      kind: "question",
      payload: {
        title: "Speed up the export",
        prompt: "Proposed Task",
        answerableOn: "trusted_device",
        allowFreeText: false,
        options: [
          { key: "start", label: "Start" },
          { key: "decline", label: "Don't start" },
        ],
        proposal: { description: "In parts", checklist: ["Same totals"] },
      },
    });
    const { text } = await show(proposal);
    expect(text()).not.toContain("Files for the agent");
    const named = await show(guardrail({ ...proposal, attachments: [file, gone] }));
    expect(named.text()).toContain("Files for the agent");
    expect(named.text()).toContain(`\u2068${name}\u2069 1.2 MB`);
    expect(named.text()).toContain("\u2068old.csv\u2069 Removed by you");
  });
  it("says who asked, leads to them, and starts only after its end was on the screen", async () => {
    const onOpenOutside = vi.fn();
    const proposal = guardrail({
      kind: "question",
      origin: {
        conversationId: "group_1",
        title: "Export",
        speaker: "Mei",
        sourceLabel: "#eng (Telegram)",
      },
      payload: {
        title: "Speed up the export",
        prompt: "Proposed Task",
        answerableOn: "trusted_device",
        allowFreeText: false,
        options: [
          { key: "start", label: "Start" },
          { key: "decline", label: "Don't start" },
        ],
        proposal: { description: "x".repeat(601), checklist: ["Keep the same totals"] },
      },
    });
    const { root, onAnswer, text } = await show(proposal, { onOpenOutside });
    expect(text()).toContain("Keep the same totals");
    act(() => byTestID(root, "bot-decision-card-g1-origin").props["onPress"]());
    expect(onOpenOutside).toHaveBeenCalledExactlyOnceWith("group_1");
    const start = () => byTestID(root, "bot-decision-card-g1-start").props;
    expect(start()["disabled"]).toBe(true);
    drawText(root, { shown: 260, whole: 600 });
    expect(start()["disabled"]).toBe(true);
    scrollText(root, 340);
    expect(start()["disabled"]).toBe(false);
    await press(root, "Start");
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith({
      kind: "option",
      optionKey: "start",
      label: "Start",
      fullTextOpened: true,
    });
  });
});

describe("a guardrail", () => {
  it("is approved or declined by a press, but not by one that came with the card", async () => {
    const onAnswer = vi.fn();
    const early = render(
      <BotDecisionCard
        card={guardrail()}
        botName="Iris"
        currentDeviceLabel="iPhone"
        when="2m"
        onAnswer={onAnswer}
      />,
    );
    drawText(early);
    await press(early, "Approve");
    expect(onAnswer).not.toHaveBeenCalled();

    const { root, onAnswer: answered } = await show(guardrail());
    drawText(root);
    await press(root, "Approve");
    expect(answered).toHaveBeenLastCalledWith({ decision: "approve", fullTextOpened: true });
    await press(root, "Decline");
    expect(answered).toHaveBeenLastCalledWith({ decision: "reject" });
  });

  it("says in plain words that text from outside caused it, and leads to Settings", async () => {
    const onOpenBotSettings = vi.fn();
    const { root, text } = await show(
      guardrail({
        payload: {
          title: "Approve MEMORY.md update",
          ruleId: "tainted_write",
          ruleLabel: "Untrusted content taint guard",
          actionCommand: "Prefers tabs",
        },
      }),
      { onOpenBotSettings },
    );
    expect(text()).toContain("Iris received text from outside");
    expect(text()).not.toMatch(/taint|untrusted/i);
    await press(root, "Open Settings");
    expect(onOpenBotSettings).toHaveBeenCalledOnce();
  });

  it("can be approved only after the end of a long text was on the screen", async () => {
    const { root, onAnswer } = await show(
      guardrail({
        payload: {
          title: "Run a command",
          ruleId: "prod_db",
          ruleLabel: "Production writes need your approval",
          actionCommand: "Cut here.",
          fullTextRequired: true,
          fields: [{ label: "Command", value: `echo ${"a".repeat(800)}; rm -rf ~/work` }],
        },
      }),
    );
    drawText(root, { shown: 260, whole: 470 });
    expect(byTestID(root, APPROVE).props["disabled"]).toBe(true);
    expect(textOf(byTestID(root, "card-read-on"))).toContain("10 more lines");
    scrollText(root, 210);
    expect(shows(root, "card-read-on")).toBe(false);
    await press(root, "Approve");
    expect(onAnswer).toHaveBeenCalledWith({ decision: "approve", fullTextOpened: true });
  });

  it("takes no answer while its computer is offline or an answer is on its way", async () => {
    const { root, text } = await show(guardrail(), { offlineComputer: "Studio" });
    expect(text()).toContain("Studio is offline");
    expect(byTestID(root, APPROVE).props["disabled"]).toBe(true);
    const sending = await show(guardrail(), { pending: true });
    expect(byTestID(sending.root, APPROVE).props["disabled"]).toBe(true);
  });
});

describe("a settled card", () => {
  it("is what was said for a question: the question and the answer", async () => {
    const question = {
      kind: "question",
      status: "answered",
      payload: {
        title: "Also fix Chrome?",
        prompt: "It has the same bug.",
        answerableOn: "trusted_device",
        options: [{ key: "1", label: "Fix together" }],
      },
      answer: {
        kind: "option",
        optionKey: "1",
        label: "Fix together",
        source: { kind: "trusted_device" },
      },
    };
    const here = await show(guardrail({ ...question, answeredBy: "iPhone" }));
    expect(here.text()).toBe("Also fix Chrome?Fix together");
    await press(here.root, "Also fix Chrome?");
    expect(here.text()).toContain("It has the same bug.");

    const elsewhere = await show(guardrail({ ...question, answeredBy: "MacBook Pro" }));
    expect(elsewhere.text()).toContain("Answered on MacBook Pro");
  });

  it.each([
    [
      { status: "answered", answeredBy: "MacBook Pro", answer: { decision: "approve" } },
      ["Approved", "Answered on MacBook Pro"],
    ],
    [{ status: "expired", staleReason: "The Task was canceled" }, ["The Task was canceled"]],
    [
      { kind: "delivery", status: "superseded", staleReason: "Moved to its Local Task" },
      ["Moved to its Local Task"],
    ],
  ])("is one line without answers: %o", async (changes, says) => {
    const { root, text } = await show(guardrail(changes));
    for (const words of says) expect(text()).toContain(words);
    expect(shows(root, APPROVE)).toBe(false);
  });
});

describe("a turn that ended without an answer (decision 0122)", () => {
  it("says what the agent said, and offers Retry before another model", async () => {
    const onUseAnotherModel = vi.fn();
    const { root, onAnswer, text } = await show(
      turnError({
        title: "Codex stopped before answering",
        summary: "Codex exited with code 1 before its first reply.",
        cause: "model",
        agentLabel: "codex",
        retryItemId: "item_1",
        outputTail: ["error: Codex exited (code 1)"],
      }),
      { onUseAnotherModel },
    );
    expect(
      root.container.queryAll(({ props }) => props["accessibilityLabel"] === "What codex said"),
    ).toHaveLength(1);
    expect(text()).toContain("error: Codex exited (code 1)");
    await press(root, "Use another model");
    expect(onUseAnotherModel).toHaveBeenCalledOnce();
    await press(root, "Retry");
    expect(onAnswer).toHaveBeenCalledWith({ decision: "retry" });
  });

  it("quotes a message that was not finished, and can be dismissed", async () => {
    const { root, onAnswer, text } = await show(
      turnError({
        title: "Your message was interrupted",
        summary: "Sigo restarted on MacBook Pro while Iris was answering.",
        cause: "interrupted",
        retryItemId: "item_1",
        quote: "Check the JPY rounding",
      }),
    );
    expect(text()).toContain("Check the JPY rounding");
    await press(root, "Dismiss");
    expect(onAnswer).toHaveBeenCalledWith({ decision: "dismiss" });
  });

  it("can run a turn again that no message started, and does not speak of one", async () => {
    const { root, onAnswer, text } = await show(
      turnError({
        title: "Codex stopped before answering",
        summary: "Codex exited with code 3.",
        cause: "model",
        retryTurnId: "turn_1",
      }),
    );
    expect(text()).not.toContain("your message");
    await press(root, "Retry");
    expect(onAnswer).toHaveBeenCalledWith({ decision: "retry" });
  });

  it("has no Retry for the turn of a Routine, but can be dismissed", async () => {
    const { root, onAnswer } = await show(
      turnError({
        title: "Codex stopped before answering",
        summary: "Codex exited with code 3.",
        cause: "model",
      }),
    );
    await expect(press(root, "Retry")).rejects.toThrow("No control");
    await press(root, "Dismiss");
    expect(onAnswer).toHaveBeenCalledWith({ decision: "dismiss" });
  });
});
