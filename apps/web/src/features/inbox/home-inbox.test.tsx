import type { ChatStatus } from "@sigo/daemon-protocol";
import { ChatRefusalCode } from "@sigo/daemon-protocol";
import { NO_INBOX_MARK, type InboxEntry } from "@sigo/terminals/contract";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";

import { fakeChat, type FakeChatScript, type FakeStatus } from "../../ui/testing/fake-chat.ts";
import { AccountInboxContext, type AccountInbox } from "./account-inbox.ts";
import { createHeldAnswers } from "./held-answers.ts";
import { HomeInbox } from "./home-inbox.tsx";
import { accountInboxView } from "./inbox-view.ts";
import { createQuestionReader } from "./question-reader.ts";

// The first page's cards on a scripted computer: the Inbox says who waits, Chat says what is asked.

const opened = vi.hoisted(() => vi.fn());
vi.mock("../environment/use-open-terminal-pane.ts", () => ({ useOpenTerminalPane: () => opened }));
vi.mock("../conversations/use-chat-view.ts", () => ({ openAsChat: vi.fn() }));
vi.mock("../workspaces/workspace-inbox-items.tsx", () => ({
  useAccountWorkspaceInbox: () => ({ items: [] }),
}));

const NOW = 10_000;
const reference = { environmentId: "mac", coreId: "core", terminalId: "t1" };
const entry: InboxEntry = {
  reference,
  createdAt: 1,
  group: "attention",
  state: "needs_you",
  title: "Reader fix",
  agent: "claude-code",
  kind: null,
  message: "Claude needs your permission",
  progress: null,
  since: 5_000,
  turn: 1,
  parent: null,
  cwd: "/repo/sigo",
  request: { reference, createdAt: 1, turn: 1, blockedAt: 5_000 },
  mark: NO_INBOX_MARK,
};

const asking: FakeStatus = {
  phase: {
    case: "asking",
    value: {
      request: {
        id: "r1",
        command: "git push",
        questions: [
          {
            id: "q1",
            text: "Run this command?",
            options: [
              { id: "yes", label: "Yes" },
              { id: "no", label: "No" },
            ],
          },
        ],
      },
    },
  },
};

function show(script: FakeChatScript) {
  const fake = fakeChat(script);
  const answers = createHeldAnswers({
    send: async ({ question, answers: given }) => (await fake.chat.answer(question, given))?.text,
    onHeld: () => undefined,
    onSending: () => undefined,
    onSettled: () => undefined,
  });
  const questions = createQuestionReader(() => fake.chat);
  const page = (entries: readonly InboxEntry[]) => {
    const inboxes: AccountInbox["inboxes"] = [
      {
        computer: { id: "mac", name: "MacBook Pro", online: true, lastSeenAt: null },
        inbox: { entries: [...entries], fallback: null },
        connected: true,
        refused: undefined,
      },
    ];
    const inbox = {
      inboxes,
      view: accountInboxView(inboxes, new Set(["mac"]), NOW),
      devices: [],
      answers,
      questions,
      clientFor: () => undefined,
      needsYou: entries.length,
      now: NOW,
      mark: vi.fn(),
      decide: vi.fn(),
    } as unknown as AccountInbox;
    return (
      <AccountInboxContext value={inbox}>
        <HomeInbox />
      </AccountInboxContext>
    );
  };
  const { rerender } = render(page([entry]));
  return {
    ...fake,
    held: answers,
    report: (entries: readonly InboxEntry[]) => rerender(page(entries)),
    sent: () => fake.calls.filter(({ method }) => method === "Answer").map(({ input }) => input),
  };
}

beforeEach(() => opened.mockClear());

test("answers from the card, held for a moment so it can be taken back", async () => {
  const { held, sent } = show({ status: asking });
  const card = await screen.findByRole("listitem", { name: "Reader fix" });
  expect(await within(card).findByText("git push")).toBeInTheDocument();
  fireEvent.click(within(card).getByRole("button", { name: "Yes" }));
  await waitFor(() => expect(screen.queryByRole("listitem")).toBeNull());
  act(() => void held.undo());
  expect(await screen.findByRole("button", { name: "Yes" })).toBeInTheDocument();
  expect(sent()).toEqual([]);
});

test("an answer that did not go in brings the card back with the reason", async () => {
  const { held, sent } = show({
    status: asking,
    replies: {
      Answer: () => ({ refusal: { code: ChatRefusalCode.NOT_SENT, text: "It asks again." } }),
    },
  });
  fireEvent.click(await screen.findByRole("button", { name: "No" }));
  // Another answer sends the one that is held.
  act(() =>
    held.hold({
      request: { ...entry.request!, turn: 2 },
      question: "other",
      said: "",
      answers: [],
      text: "",
      whose: "",
    }),
  );
  expect(await screen.findByRole("alert")).toHaveTextContent("It asks again.");
  expect(sent()[0]).toMatchObject({
    requestId: "r1",
    answers: [{ questionId: "q1", optionIds: ["no"] }],
  });
});

test("an agent that shows its own screen is opened as a chat", async () => {
  show({ status: { phase: { case: "panel", value: { id: "p1" } } } });
  fireEvent.click(await screen.findByRole("button", { name: "Open" }));
  expect(screen.getByText("Claude needs your permission")).toBeInTheDocument();
  expect(opened).toHaveBeenCalledWith(reference);
});

test("says who answered elsewhere before the card leaves, and an agent that went on is not shown", async () => {
  const { change, report } = show({ status: asking });
  await screen.findByRole("button", { name: "Yes" });
  const answered = {
    requestId: "r1",
    question: "Run this command?",
    answer: "Yes",
    device: "iPhone",
    at: 6_000,
  } satisfies Partial<ChatStatus["answered"]>;
  change({ status: { phase: { case: "working", value: { line: "Running" } }, answered } });
  expect(await screen.findByText(/Answered on iPhone/)).toBeInTheDocument();
  report([]);
  await waitFor(() => expect(screen.queryByRole("listitem")).toBeNull());
  expect(screen.getByText("Nothing needs you right now.")).toBeInTheDocument();
});
