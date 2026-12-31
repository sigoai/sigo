import { useChat } from "@sigo/conversations/headless";
import {
  ChatNoticeTone,
  ChatRefusalCode,
  ChatRequestKind,
  ChatStepKind,
  ChatWorkState,
} from "@sigo/daemon-protocol";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { createChatDrafts } from "./chat-drafts.ts";
import { ChatThread, type ChatThreadFiles } from "./chat-thread.tsx";
import {
  fakeChat,
  type FakeChatScript,
  type FakeRow,
  type FakeStatus,
} from "./testing/fake-chat.ts";

const slot = createChatDrafts();
let conversation = 0;

function show(script: FakeChatScript, files?: ChatThreadFiles) {
  const fake = fakeChat(script);
  const draftSlot = slot.slot(String((conversation += 1)));
  function Shown() {
    return (
      <ChatThread
        chat={fake.chat}
        snapshot={useChat(fake.chat, 100)}
        app="claude-code"
        agentName="Claude Code"
        computer="MacBook Pro"
        folder="sigo"
        files={files}
        draftSlot={draftSlot}
      />
    );
  }
  render(<Shown />);
  const sent = (method: string) =>
    fake.calls.filter((call) => call.method === method).map(({ input }) => input);
  return { ...fake, sent };
}

const field = (name: string | RegExp = "Message Claude Code") =>
  screen.findByRole("textbox", { name });
const write = (box: HTMLElement, value: string) => fireEvent.change(box, { target: { value } });
const press = (box: HTMLElement, key: string) => fireEvent.keyDown(box, { key });

const reply = (id: string, text: string, rest: FakeRow = {}): FakeRow => ({
  id,
  kind: { case: "reply", value: { text } },
  ...rest,
});
const asking = (
  request: NonNullable<
    Extract<NonNullable<FakeStatus["phase"]>, { case: "asking" }>["value"]["request"]
  >,
): FakeStatus => ({ phase: { case: "asking", value: { request } } });

const YES_NO = [
  { id: "yes", label: "Yes" },
  { id: "no", label: "No" },
] as const;
const PERMISSION = asking({
  id: "r1",
  kind: ChatRequestKind.PERMISSION,
  command: "git push",
  questions: [{ id: "q1", text: "Run this command?", options: YES_NO }],
});
const idle: FakeStatus = { phase: { case: "idle", value: {} } };

/** The first 600 ms belong to what was on the screen before (rule A6). */
const pastTheGuard = () => {
  const now = performance.now();
  vi.spyOn(performance, "now").mockImplementation(() => now + 5_000);
};

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test("draws the rows in the computer's words and opens one only when it is asked to", async () => {
  const onOpenFile = vi.fn();
  const { sent } = show(
    {
      status: idle,
      rows: [
        { id: "you", kind: { case: "you", value: { text: "Fix the reader" } } },
        {
          id: "group",
          opens: true,
          kind: { case: "steps", value: { line: "Read 2 files", problem: "1 failed" } },
        },
        {
          id: "single",
          kind: {
            case: "steps",
            value: {
              line: "Ran pnpm test",
              step: {
                id: "step-1",
                kind: ChatStepKind.COMMAND,
                verb: "Ran",
                subject: "pnpm test",
                state: ChatWorkState.DONE,
                opens: true,
              },
            },
          },
        },
        {
          id: "divider",
          kind: {
            case: "notice",
            value: { text: "Context compacted", tone: ChatNoticeTone.DIVIDER },
          },
        },
        reply("done", "Done."),
      ],
      details: {
        group: {
          steps: [
            { id: "s1", kind: ChatStepKind.FILE, verb: "Read", subject: "a.ts" },
            { id: "s2", kind: ChatStepKind.FILE, verb: "Read", subject: "b.ts" },
          ],
        },
        "step-1": { lines: [{ text: "3 passed" }], foot: "Exit 0" },
      },
    },
    { onOpenFile },
  );
  expect(await screen.findByText("Fix the reader")).toBeVisible();
  expect(screen.getByText("Done.")).toBeVisible();
  expect(screen.getByText("Context compacted")).toBeVisible();
  expect(screen.getByText("1 failed")).toBeVisible();
  expect(sent("ReadDetail")).toEqual([]);

  fireEvent.click(screen.getByRole("button", { name: /Read 2 files/ }));
  expect(await screen.findByText("b.ts")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /pnpm test/ }));
  expect(await screen.findByText("3 passed")).toBeVisible();
  expect(sent("ReadDetail")).toMatchObject([{ id: "group" }, { id: "step-1" }]);
});

test("answers a permission once, and brings the card back with the reason when it did not go in", async () => {
  let refused = true;
  const { sent, change } = show({
    status: PERMISSION,
    replies: {
      Answer: () =>
        refused
          ? { refusal: { code: ChatRefusalCode.NOT_SENT, text: "Claude Code did not take it." } }
          : {},
    },
  });
  const card = await screen.findByRole("region", { name: "Waiting for reply" });
  expect(within(card).getByText("git push")).toBeVisible();
  fireEvent.click(within(card).getByRole("button", { name: "Yes" }));
  expect(await screen.findByText("Claude Code did not take it.")).toBeVisible();

  refused = false;
  fireEvent.click(screen.getByRole("button", { name: "Yes" }));
  await waitFor(() =>
    expect(screen.queryByRole("region", { name: "Waiting for reply" })).toBeNull(),
  );
  const answer = { requestId: "r1", answers: [{ questionId: "q1", optionIds: ["yes"] }] };
  expect(sent("Answer")).toMatchObject([answer, answer]);

  // This device answered, so nobody has to be told who did.
  change({ status: { ...idle, answered: { requestId: "r1", answer: "Yes", device: "iPhone" } } });
  await act(async () => undefined);
  expect(screen.queryByText(/Answered on/)).toBeNull();
});

test("asks several questions one by one and sends every answer once, after the last", async () => {
  const { sent } = show({
    status: asking({
      id: "r2",
      questions: [
        {
          id: "q1",
          text: "Which checks?",
          several: true,
          options: [
            { id: "a", label: "Types" },
            { id: "b", label: "Lint" },
          ],
        },
        { id: "q2", text: "Who reviews?", ownWords: true, options: YES_NO },
      ],
    }),
  });
  fireEvent.click(await screen.findByRole("checkbox", { name: "Types" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Lint" }));
  pastTheGuard();
  fireEvent.click(screen.getByRole("button", { name: "Send 2 answers" }));

  fireEvent.click(await screen.findByRole("button", { name: /Back to question 1/ }));
  expect(screen.getByRole("checkbox", { name: "Lint" })).toBeChecked();
  fireEvent.click(screen.getByRole("checkbox", { name: "Lint" }));
  vi.mocked(performance.now).mockReturnValue(performance.now() + 5_000);
  fireEvent.click(screen.getByRole("button", { name: /^Send/ }));

  const own = await field("Or answer in your own words");
  vi.mocked(performance.now).mockReturnValue(performance.now() + 5_000);
  write(own, "Iris");
  expect(sent("Answer")).toEqual([]);
  press(own, "Enter");
  await waitFor(() => expect(sent("Answer")).toHaveLength(1));
  expect(sent("Answer")).toMatchObject([
    {
      requestId: "r2",
      answers: [
        { questionId: "q1", optionIds: ["a"] },
        { questionId: "q2", text: "Iris" },
      ],
    },
  ]);
});

test("a digit answers only from the card, after a moment, and never while a message is written", async () => {
  const { sent } = show({ status: PERMISSION });
  const card = await screen.findByRole("region", { name: "Waiting for reply" });
  expect(card).not.toHaveFocus();
  press(card, "1");
  pastTheGuard();
  const box = await field();
  write(box, "1");
  press(card, "1");
  write(box, "");
  press(card, "3");
  expect(sent("Answer")).toEqual([]);
  press(card, "2");
  await waitFor(() => expect(sent("Answer")).toMatchObject([{ answers: [{ optionIds: ["no"] }] }]));
});

test("says who answered elsewhere, for a moment", async () => {
  const { change } = show({ status: PERMISSION });
  await screen.findByRole("region", { name: "Waiting for reply" });
  change({
    status: {
      ...idle,
      answered: { requestId: "r1", question: "Run this command?", answer: "Yes", device: "iPhone" },
    },
  });
  expect(await screen.findByText(/Answered on iPhone/)).toBeVisible();
  await waitFor(() => expect(screen.queryByText(/Answered on iPhone/)).toBeNull());
});

test("a message shows at once, and one that did not go in returns to the field", async () => {
  let answer: (reply: unknown) => void = () => undefined;
  const { sent } = show({
    status: idle,
    rows: [reply("a", "Ready.")],
    replies: { Send: () => new Promise((resolve) => (answer = resolve)) },
  });
  const box = await field();
  write(box, "Run the tests");
  press(box, "Enter");
  expect(box).toHaveValue("");
  expect(await screen.findByText("Run the tests")).toBeVisible();
  await waitFor(() => expect(sent("Send")).toHaveLength(1));
  answer({ refusal: { code: ChatRefusalCode.NOT_SENT, text: "Not sent. The terminal is busy." } });
  expect(await screen.findByText("Not sent. The terminal is busy.")).toBeVisible();
  expect(box).toHaveValue("Run the tests");
});

test("text that waits in the terminal can be replaced or taken over", async () => {
  const { sent } = show({
    status: idle,
    replies: {
      Send: ({ replaceDraft }: { replaceDraft?: boolean }) =>
        replaceDraft
          ? {}
          : {
              refusal: { code: ChatRefusalCode.DRAFT, text: "Unsent text.", draft: "half a line" },
            },
    },
  });
  const box = await field();
  write(box, "Mine");
  press(box, "Enter");
  expect(await screen.findByText("“half a line”")).toBeVisible();
  expect(box).toHaveValue("Mine");
  fireEvent.click(screen.getByRole("button", { name: "Edit that text" }));
  expect(box).toHaveValue("half a line\nMine");
  press(box, "Enter");
  await waitFor(() => expect(sent("Send")).toHaveLength(2));
  expect(sent("Send")[1]).toMatchObject({ text: "half a line\nMine", replaceDraft: true });
});

test("the agent's own screen takes its keys and what is typed; a password shows as dots and is not kept", async () => {
  const panel = {
    id: "p1",
    screen: { lines: [{ spans: [{ text: "Password:" }] }] },
    keys: [{ key: "esc", label: "Cancel" }],
  };
  const { sent, change } = show({
    status: { phase: { case: "panel", value: panel } },
    replies: {
      Press: ({ input }: { input: { case: string } }) =>
        input.case === "text"
          ? { refusal: { code: ChatRefusalCode.STALE, text: "It is gone." } }
          : {},
    },
  });
  expect(await screen.findByText("Password:")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /Cancel/ }));
  await waitFor(() =>
    expect(sent("Press")).toMatchObject([{ panelId: "p1", input: { case: "key", value: "esc" } }]),
  );

  change({ status: { phase: { case: "panel", value: { ...panel, id: "p2", secret: true } } } });
  const secret = await screen.findByLabelText("Type into this screen", {
    selector: "input[type=password]",
  });
  pastTheGuard();
  fireEvent.input(secret, { target: { value: "hunter2" } });
  press(secret, "Enter");
  expect(secret).toHaveValue("");
  expect(await screen.findByText("It is gone.")).toBeVisible();
  expect(sent("Press").at(-1)).toMatchObject({
    panelId: "p2",
    input: { case: "text", value: "hunter2" },
  });
  expect(secret).toHaveValue("");
});

test("a device that may only look has no field and presses nothing", async () => {
  show({ status: PERMISSION, mayType: false });
  expect(await screen.findByRole("button", { name: "Yes" })).toBeDisabled();
  expect(screen.queryByRole("textbox")).toBeNull();
});

test("Undo and the next steps are ordinary messages", async () => {
  const { sent } = show({
    status: idle,
    rows: [
      reply("a", "Fixed.", {
        end: { at: 1, durationMs: 1_000, files: [{ path: "src/a.ts", added: 1 }] },
      }),
    ],
  });
  fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
  await waitFor(() => expect(sent("Send")).toHaveLength(1));
  expect(sent("Send")).toMatchObject([
    {
      text: "Undo the changes you made to this file in your last turn and restore them to their previous state:\n- src/a.ts",
    },
  ]);
});

test("a computer that does not reply is named after ten seconds", async () => {
  vi.useFakeTimers();
  show({ silent: true });
  await act(() => vi.advanceTimersByTimeAsync(9_000));
  expect(screen.queryByText("Still waiting for MacBook Pro")).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(2_000));
  expect(screen.getByText("Still waiting for MacBook Pro")).toBeVisible();
  expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled();
});

test("the plan is the step in progress while it is closed, and a list of marked steps when open", async () => {
  show({
    status: {
      phase: { case: "working", value: { line: "Running pnpm check" } },
      tasks: {
        line: "1 of 3 done",
        now: "Running the full check",
        tasks: [
          { id: "1", text: "Merge", state: ChatWorkState.DONE },
          { id: "2", text: "Run the full check", state: ChatWorkState.RUNNING },
          { id: "3", text: "Tick acceptance" },
        ],
      },
    },
  });
  const line = await screen.findByRole("button", { name: /Running the full check/ });
  expect(line.textContent).toBe("Running the full check1 of 3");
  fireEvent.click(line);
  expect(line.textContent).toBe("Plan1 of 3");
  const marks = screen
    .getAllByRole("listitem")
    .map((step) => within(step).queryByRole("img")?.getAttribute("aria-label"));
  expect(marks).toEqual(["Done", "Working", undefined]);
});
