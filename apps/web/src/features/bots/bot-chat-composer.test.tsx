import type { BotDecisionCardView } from "@sigo/bots/contract";
import type { BotAsk, GivenAnswer, LocalTaskCard } from "@sigo/bots/headless";
import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { expect, test, vi } from "vitest";

import { BotChatComposer, type BotChatComposerProps } from "./bot-chat-composer.tsx";
import { fieldWith, quietBottom } from "./testing/chat-bottom.ts";

vi.mock("./model-access-api.ts", () => ({
  useModelAccessOverview: () => ({ data: undefined }),
}));
vi.mock("./use-coding-plan-sign-in.ts", () => ({
  useCodingPlanSignIn: () => ({ pending: false, start: () => undefined }),
}));

const bottom = (over: Partial<BotChatComposerProps> = {}) => (
  <BotChatComposer {...quietBottom} {...over} />
);
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const field = () => screen.getByRole("textbox", { name: "Message Iris" });

const question = {
  id: "card_1",
  botId: "bot_iris",
  turnId: "turn_1",
  kind: "question",
  status: "pending",
  createdAt: 1,
  version: 1,
  payload: { title: "Pay page", prompt: "Which color?", options: [{ key: "red", label: "Red" }] },
  updatedAt: 1,
} as unknown as BotDecisionCardView;
const ask = { from: "bot", key: "card_1", since: 1, card: question } as BotAsk;
const signIn = {
  state: "sign_in_required",
  codingPlan: "codex",
  fix: { kind: "sign_in", codingPlan: "codex", command: "codex login" },
  checkedAt: 1,
} as const;

test("a used-up Cloud computer comes before everything that is asked, and words wait for it", () => {
  const calls = { onViewPlans: vi.fn(), onMoveToLocal: vi.fn(), onSend: vi.fn() };
  render(
    bottom({
      block: "quota",
      asks: [ask],
      resetTimeLabel: "8:00",
      waiting: fieldWith("Hello"),
      ...calls,
    }),
  );
  const notice = screen.getByRole("status", { name: /Cloud computer time is used up$/ });
  expect(notice).toHaveTextContent("Iris goes on at 8:00, or right now on your own computer.");
  expect(screen.queryByText("Which color?")).toBeNull();
  press("See plans");
  press("Move to your computer\u2026");
  expect(calls.onViewPlans).toHaveBeenCalledOnce();
  expect(calls.onMoveToLocal).toHaveBeenCalledOnce();
  press("Send");
  expect(calls.onSend).toHaveBeenCalledExactlyOnceWith({ text: "Hello" });
});

test("words can be sent while the computer is offline, and one line says where they wait", () => {
  const onSend = vi.fn(() => Promise.resolve("sent" as const));
  const onMoveToCloud = vi.fn();
  const away = {
    block: "offline",
    canReadLive: false,
    waiting: fieldWith("Hello"),
    onMoveToCloud,
  } as const;
  const { rerender } = render(bottom({ ...away, onSend }));
  expect(
    screen.getByText(/^Studio is offline\. What you send waits in this browser\./),
  ).toBeVisible();
  press("Send");
  expect(onSend).toHaveBeenCalledExactlyOnceWith({ text: "Hello" });
  press("Move to the cloud\u2026");
  expect(onMoveToCloud).toHaveBeenCalledOnce();

  // Once a message waits, its own line says it.
  rerender(bottom({ ...away, waits: true }));
  expect(screen.queryByText(/is offline/)).toBeNull();
  // A phone or a browser without a connection cannot tell how the computer is.
  rerender(bottom({ ...away, waitsFor: { kind: "connection" } }));
  expect(screen.getByText(/^There is no connection\./)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Move to the cloud\u2026" })).toBeNull();

  // What is asked stays in sight, and no answer leaves.
  rerender(bottom({ ...away, asks: [ask] }));
  expect(screen.getByText("Which color?")).toBeVisible();
  expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
});

test("a paused Bot takes a message, which waits, and an answer, and resumes from here", () => {
  const onTogglePause = vi.fn();
  const onReplyCard = vi.fn();
  const onSend = vi.fn();
  const paused = {
    block: "paused",
    waiting: fieldWith("Blue"),
    onTogglePause,
    onReplyCard,
    onSend,
  } as const;
  const { rerender } = render(bottom(paused));
  expect(screen.getByRole("status", { name: "Iris is paused" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Send" })).toBeEnabled();
  press("Resume");
  expect(onTogglePause).toHaveBeenCalledOnce();
  rerender(bottom({ ...paused, updatingBot: true }));
  expect(screen.getByRole("button", { name: "Resume" })).toBeDisabled();

  rerender(bottom({ ...paused, asks: [ask] }));
  expect(field()).toHaveAttribute("placeholder", "Or answer in your own words");
  press("Send");
  expect(onReplyCard).toHaveBeenCalledExactlyOnceWith("card_1", "Blue");
  expect(onSend).not.toHaveBeenCalled();
});

test("without a model a message waits, and the card leads to one", () => {
  render(bottom({ modelReadiness: signIn, waiting: fieldWith("Hello") }));
  expect(screen.getByRole("button", { name: "Sign in" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "Send" })).toBeEnabled();
});

test("a limit that ends by itself is one line with the way around it, until a message waits", () => {
  const onOpenModelSettings = vi.fn();
  const limited = {
    modelReadiness: {
      state: "limit_reached",
      codingPlan: "codex",
      fix: { kind: "wait_for_reset", resetsAt: null },
      checkedAt: null,
    },
    onOpenModelSettings,
    waiting: fieldWith("Hello"),
  } as const;
  const { rerender } = render(bottom(limited));
  expect(screen.getByText("Your Codex plan is used up. What you send waits.")).toBeVisible();
  press("Use another model");
  expect(onOpenModelSettings).toHaveBeenCalledOnce();
  expect(screen.getByRole("button", { name: "Send" })).toBeEnabled();
  rerender(bottom({ ...limited, waits: true }));
  expect(screen.queryByText(/is used up/u)).toBeNull();
});

test("an address that is shown once comes first, and stays when it cannot be copied", async () => {
  const onClaimedWebhookUrlChange = vi.fn();
  const claimedWebhookUrl = {
    title: "Deploys",
    url: "https://api.sigo.test/hook/once",
    copied: false,
  };
  render(bottom({ asks: [ask], claimedWebhookUrl, onClaimedWebhookUrlChange }));
  expect(screen.getByRole("status", { name: "Copy this address now" })).toHaveTextContent(
    "https://api.sigo.test/hook/once",
  );
  expect(screen.queryByText("Which color?")).toBeNull();
  press("Done");
  expect(onClaimedWebhookUrlChange).toHaveBeenCalledExactlyOnceWith(null);
});

test.each([
  ["come back to the field", ""],
  ["do not replace what was written since", "Something else"],
])("changes that did not arrive %s", (_what, since) => {
  const result = { key: "review_1", task: { title: "Fix pay click" } } as LocalTaskCard;
  const given: GivenAnswer = Symbol("given");
  let state: "sending" | "not_sent" = "sending";
  const answer = vi.fn(() => given);
  function Page() {
    const [draft, setDraft] = useState("");
    const [changesTo, setChangesTo] = useState<LocalTaskCard | undefined>(result);
    return bottom({
      waiting: fieldWith(draft, { onDraftChange: setDraft }),
      changesTo,
      onChangesTo: setChangesTo,
      tasks: {
        ...quietBottom.tasks,
        answer,
        outcomeOf: () => (state === "sending" ? { state } : { state, reason: "Studio is away." }),
      },
    });
  }
  const { rerender } = render(<Page />);
  fireEvent.change(field(), { target: { value: "Keep the old color" } });
  press("Send");
  expect(answer).toHaveBeenCalledExactlyOnceWith(result, {
    kind: "request_changes",
    feedback: "Keep the old color",
  });
  expect(field()).toHaveValue("");
  expect(screen.queryByText("Changes to Fix pay click")).toBeNull();

  if (since) fireEvent.change(field(), { target: { value: since } });
  state = "not_sent";
  rerender(<Page />);
  expect(field()).toHaveValue(since || "Keep the old color");
  expect(screen.queryAllByText("Changes to Fix pay click")).toHaveLength(since ? 0 : 1);
});

test("an archived conversation says above its field that the next message brings it back", () => {
  const note = "Archived. Your next message brings it back.";
  const { rerender } = render(bottom({ archived: true }));
  expect(screen.getByText(note)).toBeVisible();
  expect(field()).toBeEnabled();
  rerender(bottom());
  expect(screen.queryByText(note)).toBeNull();
});

test("an old message is asked about before it goes, and new words take its place", () => {
  const question = {
    title: "Do you still need this answered?",
    text: "Your message waited 7 hours for Studio, which is back now.",
    cancel: "Cancel message",
    answer: "Answer it",
    onCancel: vi.fn(),
    onAnswer: vi.fn(),
  };
  const take = vi.fn(() => true);
  const onSend = vi.fn(() => Promise.resolve("sent" as const));
  const waiting = fieldWith("Only the summary", { question, take });
  const { rerender } = render(bottom({ waiting, onSend }));
  expect(screen.getByRole("status", { name: question.title })).toHaveTextContent(question.text);
  expect(field()).toHaveAttribute("placeholder", "Or write what you need now");
  press("Cancel message");
  press("Answer it");
  expect(question.onCancel).toHaveBeenCalledOnce();
  expect(question.onAnswer).toHaveBeenCalledOnce();
  press("Send");
  expect(take).toHaveBeenCalledExactlyOnceWith("Only the summary", {
    asked: true,
    withFiles: false,
  });
  expect(onSend).not.toHaveBeenCalled();

  // What the Bot asks comes first, and then the words answer that.
  rerender(bottom({ waiting, asks: [ask] }));
  expect(screen.queryByText(question.title)).toBeNull();
  expect(screen.getByText("Which color?")).toBeVisible();
});

test("a message that is changed has the field to itself, also while the Bot asks something", () => {
  const stopEditing = vi.fn();
  const take = vi.fn(() => true);
  const waiting = fieldWith("New words", { editing: true, stopEditing, take });
  render(bottom({ waiting, asks: [ask], block: "offline", canReadLive: false }));
  expect(screen.getByText("Editing your message")).toBeVisible();
  expect(screen.queryByText("Which color?")).toBeNull();
  press("Send");
  expect(take).toHaveBeenCalledOnce();
  press("Keep the message as it was");
  expect(stopEditing).toHaveBeenCalledOnce();
});
