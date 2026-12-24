import type { ConversationAsk, ConversationEntry } from "@sigo/conversations/contract";
import {
  previewProtoInbox,
  ProtoInboxControlDeniedError,
  replyProtoInbox,
} from "@sigo/terminals/client";
import { NO_INBOX_MARK, type InboxEntry, type InboxRequest } from "@sigo/terminals/contract";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { EnvironmentClient } from "../environment/environment-api.ts";
import { SETTLED_MS, TAIL_REFRESH_MS, useChatRequest } from "./use-chat-request.ts";

vi.mock("@sigo/terminals/client", async (original) => ({
  ...(await original<typeof import("@sigo/terminals/client")>()),
  previewProtoInbox: vi.fn(),
  replyProtoInbox: vi.fn(),
}));

const client = { rpc: {} } as Pick<EnvironmentClient, "rpc">;
const reference = { environmentId: "e", coreId: "c", terminalId: "w1" };
const request: InboxRequest = { reference, createdAt: 1, turn: 1, blockedAt: 5 };
const attention = { since: 5, others: 0 };

function entry(state: "needs_you" | "in_progress"): InboxEntry {
  return {
    reference,
    createdAt: 1,
    group: state === "needs_you" ? "attention" : "active",
    state,
    title: "claude",
    agent: "claude-code",
    kind: state === "needs_you" ? "question" : null,
    message: state === "needs_you" ? "Push now?" : null,
    progress: null,
    since: 5,
    turn: 1,
    parent: null,
    cwd: null,
    request: state === "needs_you" ? request : null,
    mark: NO_INBOX_MARK,
  };
}

/** A bridge's permission request on Inbox's question (`Push now?`), as the conversation carries it. */
function permissionEntries(options: { key: "1" | "2"; text: string }[]): ConversationEntry[] {
  return [{ id: "p1", kind: "permission", toolUseId: "tc1", question: "Push now?", options }];
}

function mount(initial: InboxEntry) {
  return renderHook(
    ({ current }: { current: InboxEntry }) =>
      useChatRequest({
        client,
        entry: current,
        attention: current.state === "needs_you" ? attention : undefined,
        enabled: true,
      }),
    { initialProps: { current: initial } },
  );
}

/** Lets the card's first read of the terminal's last lines arrive; until then it takes no key. */
const linesRead = () => act(async () => undefined);

beforeEach(() => {
  vi.mocked(previewProtoInbox).mockResolvedValue({ status: "current", tail: [], agent: null });
});

afterEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe("useChatRequest", () => {
  test("sends a key through Quick reply; the answered card leaves without asking who answered", async () => {
    vi.mocked(replyProtoInbox).mockResolvedValue({ status: "sent", agent: null });
    const hook = mount(entry("needs_you"));
    expect(hook.result.current.request).toMatchObject({ question: "Push now?", waitedSince: 5 });
    await linesRead();

    act(() => hook.result.current.onKey("esc"));
    await waitFor(() => expect(replyProtoInbox).toHaveBeenCalledOnce());
    expect(replyProtoInbox).toHaveBeenCalledWith(
      client.rpc,
      request,
      { kind: "key", key: "esc" },
      undefined,
      undefined,
    );

    await act(async () => hook.rerender({ current: entry("in_progress") }));
    expect(hook.result.current.request).toBeUndefined();
    // Only the live card's read of the terminal tail; nobody is asked who answered.
    expect(previewProtoInbox).toHaveBeenCalledOnce();
  });

  test("a card with bare keys shows the terminal's last lines; a bridge's options replace them", async () => {
    vi.mocked(previewProtoInbox).mockResolvedValue({
      status: "current",
      tail: ["Run mkdir -p /tmp/x?", "› 1. Yes, proceed", "  2. No"],
      agent: null,
    });
    const permission = permissionEntries([{ key: "1", text: "Allow" }]);
    const hook = renderHook(
      ({ asked }: { asked: ConversationEntry[] | undefined }) =>
        useChatRequest({
          client,
          entry: entry("needs_you"),
          attention,
          enabled: true,
          entries: asked,
        }),
      { initialProps: { asked: undefined as ConversationEntry[] | undefined } },
    );
    await waitFor(() =>
      expect(hook.result.current.request?.tail).toEqual([
        "Run mkdir -p /tmp/x?",
        "› 1. Yes, proceed",
        "  2. No",
      ]),
    );
    hook.rerender({ asked: permission });
    expect(hook.result.current.request?.tail).toBeUndefined();
  });

  test("the terminal's lines follow the prompt while the card shows; a bare title gives way to them", async () => {
    vi.useFakeTimers();
    const first = ["Allow Computer Use to use Sigo?", "› 1. Allow", "  2. Cancel"];
    const next = ["Allow Computer Use to click?", "› 1. Allow", "  2. Cancel"];
    vi.mocked(previewProtoInbox).mockResolvedValue({ status: "current", tail: first, agent: null });
    // Codex reports no prompt text, only its window title.
    const titled = { ...entry("needs_you"), title: "Action Required | sigo", message: null };
    const hook = mount(titled);
    expect(hook.result.current.request?.question).toBe("Action Required | sigo");

    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(hook.result.current.request).toMatchObject({ question: "", tail: first });

    vi.mocked(previewProtoInbox).mockResolvedValue({ status: "current", tail: next, agent: null });
    await act(async () => vi.advanceTimersByTimeAsync(TAIL_REFRESH_MS));
    expect(hook.result.current.request?.tail).toEqual(next);

    // Once the request is gone, nothing reads the terminal any more.
    await act(async () => hook.rerender({ current: entry("in_progress") }));
    const reads = vi.mocked(previewProtoInbox).mock.calls.length;
    await act(async () => vi.advanceTimersByTimeAsync(TAIL_REFRESH_MS * 3));
    expect(previewProtoInbox).toHaveBeenCalledTimes(reads);
  });

  test("a card whose lines cannot be read takes no answer until they are read again", async () => {
    vi.useFakeTimers();
    vi.mocked(replyProtoInbox).mockResolvedValue({ status: "sent", agent: null });
    const first = ["Run ls?", "› 1. Yes"];
    const next = ["Run rm -rf build?", "› 1. Yes"];
    const reads = vi.mocked(previewProtoInbox);
    reads.mockResolvedValue({ status: "current", tail: first, agent: null });
    const hook = mount(entry("needs_you"));
    // Before the first lines nobody can see what a key would answer.
    act(() => hook.result.current.onKey("1"));
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(hook.result.current.request?.tail).toEqual(first);

    // The agent moves on to its next approval while the computer cannot be asked.
    reads.mockRejectedValue(new Error("The link dropped."));
    await act(async () => vi.advanceTimersByTimeAsync(TAIL_REFRESH_MS));
    expect(hook.result.current.request).toMatchObject({ inTerminal: true });
    expect(hook.result.current.request?.tail).toBeUndefined();
    act(() => hook.result.current.onKey("1"));
    expect(replyProtoInbox).not.toHaveBeenCalled();

    reads.mockResolvedValue({ status: "current", tail: next, agent: null });
    await act(async () => vi.advanceTimersByTimeAsync(TAIL_REFRESH_MS));
    expect(hook.result.current.request?.tail).toEqual(next);
    expect(hook.result.current.request?.inTerminal).toBeUndefined();
    act(() => hook.result.current.onKey("1"));
    expect(replyProtoInbox).toHaveBeenCalledOnce();
    await act(async () => vi.advanceTimersByTimeAsync(0));
  });

  test("behind another tab it asks the computer nothing, keeps the card, and reads again when shown", async () => {
    vi.useFakeTimers();
    vi.mocked(replyProtoInbox).mockResolvedValue({ status: "sent", agent: null });
    const reads = vi.mocked(previewProtoInbox);
    reads.mockResolvedValue({ status: "current", tail: ["Run ls?"], agent: null });
    const hook = renderHook(
      ({ enabled }: { enabled: boolean }) =>
        useChatRequest({ client, entry: entry("needs_you"), attention, enabled }),
      { initialProps: { enabled: true } },
    );
    await act(async () => vi.advanceTimersByTimeAsync(0));
    hook.rerender({ enabled: false });
    const asked = reads.mock.calls.length;
    await act(async () => vi.advanceTimersByTimeAsync(TAIL_REFRESH_MS * 5));
    expect(previewProtoInbox).toHaveBeenCalledTimes(asked);
    // A card with half its questions answered must not start over.
    expect(hook.result.current.request).toMatchObject({ question: "Push now?" });

    // The agent may ask something else by now, so the old lines take no answer.
    reads.mockResolvedValue({ status: "current", tail: ["Run rm?"], agent: null });
    hook.rerender({ enabled: true });
    expect(hook.result.current.request?.tail).toBeUndefined();
    act(() => hook.result.current.onKey("1"));
    expect(replyProtoInbox).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(hook.result.current.request?.tail).toEqual(["Run rm?"]);
  });

  test("a prompt text from the agent stays as the question beside the terminal's lines", async () => {
    vi.mocked(previewProtoInbox).mockResolvedValue({
      status: "current",
      tail: ["› 1. Yes"],
      agent: null,
    });
    const hook = mount(entry("needs_you"));
    await waitFor(() => expect(hook.result.current.request?.tail).toEqual(["› 1. Yes"]));
    expect(hook.result.current.request?.question).toBe("Push now?");
  });

  test("a Chat bridge's permission request offers its options and keeps them once settled", async () => {
    const options = [
      { key: "1" as const, text: "Allow" },
      { key: "2" as const, text: "Deny" },
    ];
    const permission = permissionEntries(options);
    const hook = renderHook(
      ({ current, asked }: { current: InboxEntry; asked: ConversationEntry[] | undefined }) =>
        useChatRequest({ client, entry: current, attention, enabled: true, entries: asked }),
      {
        initialProps: {
          current: entry("needs_you"),
          asked: undefined as ConversationEntry[] | undefined,
        },
      },
    );
    expect(hook.result.current.request?.options).toBeUndefined();
    // The conversation brings the options a moment after Inbox reports the request.
    hook.rerender({ current: entry("needs_you"), asked: permission });
    expect(hook.result.current.request).toMatchObject({ question: "Push now?", options });

    vi.mocked(previewProtoInbox).mockResolvedValue({
      status: "handled",
      agent: null,
      handler: {
        holder: { kind: "device", name: "iPhone" },
        at: 9,
        input: { kind: "key", key: "1" },
      },
    });
    hook.rerender({ current: entry("in_progress"), asked: undefined });
    await waitFor(() => expect(hook.result.current.request?.settled).toBeDefined());
    expect(hook.result.current.request).toMatchObject({
      options,
      settled: { device: "iPhone", answer: { key: "1" } },
    });
  });

  test("Claude Code's question tool gives the question, its header and options, then Other reply (decision 0119)", async () => {
    const ask: ConversationAsk = {
      header: "Acceptance",
      question: "Advance to done?",
      options: [{ label: "Yes", description: "Move it now." }, { label: "Wait" }],
    };
    const called = (asked: ConversationAsk): ConversationEntry[] => [
      {
        id: "c1",
        kind: "tool_call",
        toolUseId: "q1",
        tool: "other",
        name: "AskUserQuestion",
        text: "",
        ask: asked,
      },
    ];
    const hook = renderHook(
      ({ asked }: { asked: ConversationAsk | undefined }) =>
        useChatRequest({
          client,
          entry: entry("needs_you"),
          attention,
          enabled: true,
          entries: asked && called(asked),
        }),
      { initialProps: { asked: undefined as ConversationAsk | undefined } },
    );
    await waitFor(() => expect(previewProtoInbox).toHaveBeenCalledOnce());
    hook.rerender({ asked: ask });
    expect(hook.result.current.request).toMatchObject({
      question: "Advance to done?",
      header: "Acceptance",
      options: [
        { key: "1", text: "Yes", description: "Move it now." },
        { key: "2", text: "Wait" },
        { key: "3", text: "Other reply…", opensTerminal: true },
      ],
    });
    expect(hook.result.current.request?.tail).toBeUndefined();
    // Several questions, or a multiple choice, only the terminal can follow.
    hook.rerender({ asked: { ...ask, question: "Which areas?", several: true } });
    expect(hook.result.current.request).toMatchObject({
      question: "Which areas?",
      inTerminal: true,
    });
    expect(hook.result.current.request?.options).toBeUndefined();
  });

  test("several questions reach the terminal as one answer, once the last is picked (decision 0141)", async () => {
    const options = [{ label: "One" }, { label: "Two" }];
    const entries: ConversationEntry[] = [
      {
        id: "c1",
        kind: "tool_call",
        toolUseId: "q1",
        tool: "other",
        name: "AskUserQuestion",
        text: "",
        ask: {
          question: "Which branch?",
          options,
          several: true,
          questions: [
            { question: "Which branch?", options },
            { question: "Which parts?", options, multiple: true },
          ],
          next: ["enter"],
          submit: ["enter"],
        },
      },
    ];
    vi.mocked(replyProtoInbox).mockResolvedValue({ status: "sent", agent: null });
    const hook = renderHook(() =>
      useChatRequest({ client, entry: entry("needs_you"), attention, enabled: true, entries }),
    );
    expect(hook.result.current.request?.questions).toMatchObject([
      { question: "Which branch?" },
      { question: "Which parts?", multiple: true },
    ]);
    expect(hook.result.current.request).not.toHaveProperty("submit");
    act(() => hook.result.current.onAnswer([["2"], ["1", "2"]]));
    act(() => hook.result.current.onAnswer([["2"], ["1", "2"]]));
    expect(replyProtoInbox).toHaveBeenCalledExactlyOnceWith(
      client.rpc,
      request,
      { kind: "keys", keys: ["2", "1", "2", "enter", "enter"] },
      undefined,
      // The answer names the whole question it is for.
      expect.stringMatching(/Which branch\?.*Which parts\?/),
    );
    await waitFor(() => expect(hook.result.current.request).toBeDefined());
  });

  test("a request answered elsewhere stays settled for a moment, then leaves", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.mocked(previewProtoInbox).mockResolvedValue({
      status: "handled",
      agent: null,
      handler: {
        holder: { kind: "device", name: "iPhone" },
        at: 9,
        input: { kind: "key", key: "2" },
      },
    });
    const hook = mount(entry("needs_you"));
    hook.rerender({ current: entry("in_progress") });
    await waitFor(() =>
      expect(hook.result.current.request?.settled).toEqual({
        device: "iPhone",
        answer: { key: "2" },
      }),
    );
    expect(previewProtoInbox).toHaveBeenCalledWith(client.rpc, request, expect.any(AbortSignal));
    expect(hook.result.current.request?.question).toBe("Push now?");

    act(() => vi.advanceTimersByTime(SETTLED_MS));
    expect(hook.result.current.request).toBeUndefined();
  });

  test("a tap that loses the race shows who answered first and sends nothing more", async () => {
    vi.mocked(replyProtoInbox).mockResolvedValue({
      status: "handled",
      agent: null,
      handler: null,
    });
    const hook = mount(entry("needs_you"));
    await linesRead();
    act(() => hook.result.current.onKey("1"));
    await waitFor(() => expect(hook.result.current.request?.settled).toEqual({ device: null }));
    act(() => hook.result.current.onKey("2"));
    expect(replyProtoInbox).toHaveBeenCalledOnce();
  });

  test("keys outside Quick reply and repeat taps in flight send nothing", async () => {
    let finish: (value: { status: "sent"; agent: null }) => void = () => undefined;
    vi.mocked(replyProtoInbox).mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const hook = mount(entry("needs_you"));
    await linesRead();
    act(() => hook.result.current.onKey("tab"));
    act(() => hook.result.current.onKey("1"));
    act(() => hook.result.current.onKey("1"));
    expect(replyProtoInbox).toHaveBeenCalledOnce();
    await act(async () => finish({ status: "sent", agent: null }));
  });

  test("a question the agent did not stop for shows while it works and is answered through the conversation (decision 0131)", async () => {
    const asked: ConversationEntry[] = [
      { id: "u1", kind: "user", text: "pick a color" },
      {
        id: "call_q1",
        kind: "assistant",
        text: "Which color?",
        ask: {
          question: "Which color?",
          options: [
            { label: "Red", keys: ["shift+left", "1"] },
            { label: "Green", keys: ["shift+left", "2"] },
          ],
        },
      },
    ];
    let finish: (outcome: "sent") => void = () => undefined;
    const answer = vi.fn(() => new Promise<"sent">((resolve) => (finish = resolve)));
    const hook = renderHook(
      ({ current }: { current: InboxEntry }) =>
        useChatRequest({
          client,
          entry: current,
          attention: undefined,
          enabled: true,
          entries: asked,
          answer,
        }),
      { initialProps: { current: entry("in_progress") } },
    );
    expect(hook.result.current.request).toMatchObject({
      question: "Which color?",
      options: [
        { key: "1", text: "Red" },
        { key: "2", text: "Green" },
        { key: "3", text: "Other reply…", opensTerminal: true },
      ],
    });
    // How the hook answers is not something the card draws.
    expect(hook.result.current.request).not.toHaveProperty("asked");
    act(() => hook.result.current.onKey("2"));
    act(() => hook.result.current.onKey("2"));
    expect(answer).toHaveBeenCalledOnce();
    expect(answer).toHaveBeenCalledWith("call_q1", ["shift+left", "2"]);
    expect(replyProtoInbox).not.toHaveBeenCalled();
    // Codex holds the answer until its next step, so the card leaves before the conversation shows it.
    await act(async () => finish("sent"));
    expect(hook.result.current.request).toBeUndefined();
    expect(previewProtoInbox).not.toHaveBeenCalled();
  });

  test("no card for such a question once the turn ended", () => {
    const asked: ConversationEntry[] = [
      {
        id: "call_q1",
        kind: "assistant",
        text: "Which?",
        ask: { question: "Which?", options: [] },
      },
    ];
    const idle = { ...entry("in_progress"), state: "done" as const };
    const hook = renderHook(() =>
      useChatRequest({
        client,
        entry: idle,
        attention: undefined,
        enabled: true,
        entries: asked,
        answer: vi.fn(),
      }),
    );
    expect(hook.result.current.request).toBeUndefined();
  });

  test("explains clearly when a view-only device is refused on an agy permission card (SIGO-1036)", async () => {
    const onOutcome = vi.fn();
    const forbidden = new ProtoInboxControlDeniedError();
    vi.mocked(replyProtoInbox).mockRejectedValueOnce(forbidden);
    const agyEntry: InboxEntry = {
      ...entry("needs_you"),
      agent: "antigravity",
      title: "agy",
      message: null,
      request: { ...request, blockedAt: Date.parse("2026-12-17T10:00:00Z") },
    };
    const agyEntries: ConversationEntry[] = [
      {
        id: "agy-permission-1",
        kind: "permission",
        toolUseId: "agy-permission-1",
        question: "Run this command?",
        command: "touch probe.txt",
        options: [
          { key: "1", text: "Yes, run command" },
          { key: "4", text: "No, cancel" },
        ],
        escape: "Cancel",
        at: "2026-12-17T10:00:00Z",
      },
    ];
    const hook = renderHook(() =>
      useChatRequest({
        client,
        entry: agyEntry,
        attention,
        enabled: true,
        entries: agyEntries,
        onOutcome,
      }),
    );
    expect(hook.result.current.request).toMatchObject({
      question: "Run this command?",
      tool: { kind: "command", label: "touch probe.txt", defaultExpanded: true },
      options: [
        { key: "1", text: "Yes, run command" },
        { key: "4", text: "No, cancel" },
        { key: "esc", text: "Cancel" },
      ],
    });

    act(() => hook.result.current.onKey("4"));
    await waitFor(() => expect(onOutcome).toHaveBeenCalledWith("forbidden"));
  });

  test("an answer whose fate nobody knows is reported and never sent again by itself", async () => {
    vi.mocked(replyProtoInbox).mockRejectedValueOnce(new Error("The link dropped."));
    const onOutcome = vi.fn();
    const hook = renderHook(() =>
      useChatRequest({ client, entry: entry("needs_you"), attention, enabled: true, onOutcome }),
    );
    await linesRead();
    act(() => hook.result.current.onKey("esc"));
    await waitFor(() => expect(onOutcome).toHaveBeenCalledWith("unknown"));
    expect(replyProtoInbox).toHaveBeenCalledOnce();
    expect(hook.result.current.request).toBeDefined();
  });

  test("a second question of the same request is answered as its own, not as the first one", async () => {
    vi.mocked(replyProtoInbox).mockResolvedValue({ status: "sent", agent: null });
    const options = [{ key: "1" as const, text: "Allow" }];
    const first = permissionEntries(options);
    const second = [...first, ...first.map((item) => ({ ...item, id: "p2" }))];
    const hook = renderHook(
      ({ asked }: { asked: ConversationEntry[] }) =>
        useChatRequest({
          client,
          entry: entry("needs_you"),
          attention,
          enabled: true,
          entries: asked,
        }),
      { initialProps: { asked: first } },
    );
    await act(async () => hook.result.current.onKey("1"));
    hook.rerender({ asked: second });
    expect(hook.result.current.request).toMatchObject({ options });
    await act(async () => hook.result.current.onKey("1"));
    const named = vi.mocked(replyProtoInbox).mock.calls.map((call) => call[4]);
    expect(named).toHaveLength(2);
    expect(named[0]).toContain("p1");
    expect(named[1]).toContain("p2");
  });
});
