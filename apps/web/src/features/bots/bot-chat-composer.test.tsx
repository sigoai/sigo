import type { BotDecisionCardView } from "@sigo/bots/contract";
import type { BotAsk, GivenAnswer, LocalTaskCard } from "@sigo/bots/headless";
import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { expect, test, vi } from "vitest";

import { BotChatComposer, type BotChatComposerProps } from "./bot-chat-composer.tsx";
import { quietBottom } from "./testing/chat-bottom.ts";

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

test("a used-up Cloud computer comes before everything that is asked, and nothing can be sent", () => {
  const calls = { onViewPlans: vi.fn(), onMoveToLocal: vi.fn(), onSend: vi.fn() };
  render(bottom({ block: "quota", asks: [ask], resetTimeLabel: "8:00", draft: "Hello", ...calls }));
  const notice = screen.getByRole("status", { name: /Cloud computer time is used up$/ });
  expect(notice).toHaveTextContent("Iris goes on at 8:00, or right now on your own computer.");
  expect(screen.queryByText("Which color?")).toBeNull();
  press("See plans");
  press("Move to your computer\u2026");
  expect(calls.onViewPlans).toHaveBeenCalledOnce();
  expect(calls.onMoveToLocal).toHaveBeenCalledOnce();
  // What was written stays.
  expect(field()).toHaveValue("Hello");
  expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
});

test("an offline computer says what waits for it, and leads to the cloud", () => {
  const onMoveToCloud = vi.fn();
  const away = { block: "offline", canReadLive: false, draft: "Hello", onMoveToCloud } as const;
  const { rerender } = render(bottom({ ...away, offlineQueuedCount: 3 }));
  expect(screen.getByRole("status", { name: "Studio is offline" })).toHaveTextContent(
    "Iris goes on by itself when it is back. 3 events wait for it.",
  );
  expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
  press("Move to the cloud\u2026");
  expect(onMoveToCloud).toHaveBeenCalledOnce();

  // What is asked stays in sight, and no answer leaves.
  rerender(bottom({ ...away, asks: [ask] }));
  expect(screen.getByText("Which color?")).toBeVisible();
  expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
});

test("a paused Bot takes no message but still an answer, and resumes from here", () => {
  const onTogglePause = vi.fn();
  const onReplyCard = vi.fn();
  const onSend = vi.fn();
  const paused = { block: "paused", draft: "Blue", onTogglePause, onReplyCard, onSend } as const;
  const { rerender } = render(bottom(paused));
  expect(screen.getByRole("status", { name: "Iris is paused" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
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

test("without a model the Bot takes no message, and the card leads to one", () => {
  render(bottom({ modelReadiness: signIn, draft: "Hello" }));
  expect(screen.getByRole("button", { name: "Sign in" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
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
      draft,
      onDraftChange: setDraft,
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
