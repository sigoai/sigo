import {
  createBotConversationStore,
  createOutgoingMessages,
  type BotConversationRead,
} from "@sigo/bots/client";
import {
  BOT_CONVERSATION_PROTOCOL_VERSION,
  type BotDocument,
  type BotStreamEvent,
  type DeliveryEvidence,
  type LocalTask,
  type TaskAttempt,
} from "@sigo/bots/contract";
import {
  botDetailQueryOptions,
  useBotConversationSubscription,
  useOwnerConversation,
} from "@sigo/bots/headless";
import { noOutgoing } from "@sigo/bots/testing";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Profiler, useState } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";

import { toast } from "../../ui/index.ts";
import { BotLiveActivity } from "./bot-activity-row.tsx";
import { BotChatTimeline } from "./bot-chat-timeline.tsx";
import { BotLiveReply, BotReplyAnnouncement } from "./bot-live-reply.tsx";
import type { SaveBotDocumentFn } from "./bot-materials-import.ts";
import { BotTimeline } from "./bot-timeline.tsx";
import { fieldWith } from "./testing/chat-bottom.ts";
import { HomePanel } from "./testing/home-panel.tsx";
import { homeTasks } from "./testing/home-tasks.ts";
import { iris, irisDocuments } from "./testing/iris.ts";

vi.mock("../environment/use-open-terminal-pane.ts", () => ({
  useOpenTerminalPane: () => () => undefined,
}));

const messages = createOutgoingMessages();
const outgoing = () => messages;
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
/** Opens a menu (Radix opens on keyboard in jsdom). */
const openMenu = (name: string) =>
  fireEvent.keyDown(screen.getByRole("button", { name }), { key: "Enter" });

const localTask = (id: string, more: Partial<LocalTask>): LocalTask => ({
  id,
  botId: iris.id,
  title: id,
  description: "",
  checklist: [],
  requirementsVersion: 1,
  state: "nobody_working",
  attempts: [],
  revisions: [],
  openDecisions: [],
  keptWorktrees: [],
  agentRequests: [],
  ...more,
});

describe("Tasks of a Bot", () => {
  const delivered = (attemptId: string, evidence?: DeliveryEvidence): TaskAttempt => ({
    id: attemptId,
    state: "delivered",
    origin: "dispatched",
    requirementsVersion: 1,
    createdAt: 1_000,
    ...(evidence && { evidence }),
  });
  const captured = {
    kind: "captured",
    files: [{ path: "src/pay.ts", kind: "modified", lines: { added: 142, removed: 38 } }],
    totalFiles: 1,
    addedLines: 142,
    removedLines: 38,
    leftOut: [],
  } as const;
  const preview = { title: "Safari pay page", asleep: false };
  const review = localTask("Safari pay button", {
    state: "needs_you",
    attempts: [delivered("a_pay", { changes: captured, checks: [], preview })],
    revisions: [
      { number: 2, attemptId: "a_pay", review: "open", summary: "Fixed", presentedAt: 3_000 },
    ],
    openDecisions: [{ kind: "review", revision: 2 }],
  });
  const coupons = localTask("Coupon rules", {
    state: "done",
    acceptedRevision: 1,
    attempts: [delivered("a_old")],
    revisions: [
      {
        number: 1,
        attemptId: "a_old",
        review: "accepted",
        summary: "",
        presentedAt: 900,
        answeredAt: 950,
      },
    ],
  });
  const working = localTask("Faster checkout", {
    state: "working",
    attempts: [{ ...delivered("a_run"), state: "queued" }],
  });

  const waiting = localTask("Old payment code", {
    description: "Nobody uses it.\n\n- [ ] Tests pass",
    checklist: ["Tests pass"],
    requirementsVersion: 2,
  });

  const tasksPage = { page: "tasks" } as const;

  test("lists what goes on, what nobody started and what is done, and a press opens the page of a Task", () => {
    const paid = (at: number) =>
      localTask(`Paid ${at}`, { state: "done", acceptedRevision: 1, revisions: coupons.revisions });
    render(
      <HomePanel
        first={tasksPage}
        tasks={homeTasks([coupons, paid(1), paid(2), paid(3), waiting, working, review])}
      />,
    );
    const names = (section: string) =>
      within(screen.getByRole("region", { name: section }))
        .getAllByRole("button")
        .map((row) => row.textContent);
    // What needs the owner comes first.
    expect(names("Now")).toEqual([
      "Safari pay buttonReady for you to look at",
      "Faster checkoutStarts next",
    ]);
    expect(names("Not started")).toEqual(["Old payment code"]);
    expect(names("Done")).toEqual(["Coupon rules", "Paid 1", "Paid 2", "Show all 4"]);
    press("Show all 4");
    expect(names("Done")).toHaveLength(4);

    press(/^Safari pay button/);
    expect(screen.getByRole("heading", { name: "Safari pay button" })).toBeVisible();
    press("Back to Tasks");
    expect(screen.getByRole("region", { name: "Now" })).toBeVisible();
  });

  test("a Task at work can be changed, and an edit names the version it was made from", async () => {
    const sent = vi.fn(async () => ({ task: { ...working, state: 1 } }));
    render(
      <HomePanel
        first={{ page: "task", taskId: "Faster checkout" }}
        tasks={homeTasks([working], sent)}
      />,
    );
    openMenu("More for Faster checkout");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Edit\u2026" }));
    expect(
      screen.getByText(/^The agent at work does not get what you change here\./),
    ).toBeVisible();
    fireEvent.change(screen.getByRole("textbox", { name: "Task" }), {
      target: { value: "Fast checkout" },
    });
    press("Save");
    await waitFor(() =>
      expect(sent).toHaveBeenCalledWith(
        expect.objectContaining({
          method: "EditLocalTask",
          input: expect.objectContaining({
            taskId: "Faster checkout",
            requirementsVersion: 1,
            title: "Fast checkout",
          }),
        }),
      ),
    );
  });

  test("a Task that nobody works on leads to the Bot, or is canceled", async () => {
    const sent = vi.fn(async () => ({ task: undefined }));
    const onWrite = vi.fn();
    render(
      <HomePanel
        first={{ page: "task", taskId: "Old payment code" }}
        tasks={homeTasks([waiting], sent)}
        onWrite={onWrite}
      />,
    );
    expect(screen.getByRole("region", { name: "Done when" })).toHaveTextContent("Tests pass");
    press("Tell Iris what to do\u2026");
    expect(onWrite).toHaveBeenCalledExactlyOnceWith("About \u201cOld payment code\u201d: ");

    openMenu("More for Old payment code");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Cancel Task\u2026" }));
    fireEvent.click(await screen.findByRole("button", { name: "Cancel Task" }));
    await waitFor(() =>
      expect(sent).toHaveBeenCalledWith(
        expect.objectContaining({
          method: "CancelLocalTask",
          input: expect.objectContaining({ taskId: "Old payment code" }),
        }),
      ),
    );
  });

  test("a Task that nobody began can be talked about, and the words go to its own conversation", async () => {
    const sent: unknown[] = [];
    const reply: Parameters<typeof homeTasks>[1] = ({ method, input }) => {
      if (method === "GetBotConversation") return Promise.resolve({ items: [] });
      if (method === "SendBotMessage") sent.push(input);
      return new Promise<unknown>(() => undefined);
    };
    const fresh = { ...waiting, conversationId: "about_payment" };
    render(
      <HomePanel
        first={{ page: "task", taskId: "Old payment code" }}
        tasks={homeTasks([fresh], reply)}
      />,
    );
    const field = screen.getByPlaceholderText("Message Iris about this Task");
    fireEvent.change(field, { target: { value: "Start with the webhook." } });
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() =>
      expect(sent).toMatchObject([
        { conversationId: "about_payment", text: "Start with the webhook." },
      ]),
    );
    // The words leave the field and stand under it, also before the computer answers.
    expect(field).toHaveValue("");
    expect(screen.getByText("Start with the webhook.")).toBeVisible();
  });

  test("a Task that needs you leads to its card, and its result opens beside it", () => {
    const onShowTask = vi.fn();
    const open = vi.fn();
    render(
      <HomePanel
        first={{ page: "task", taskId: "Safari pay button" }}
        tasks={homeTasks([review])}
        onShowTask={onShowTask}
        livePreview={{ busyAttemptId: undefined, open }}
      />,
    );
    press("Show in chat");
    expect(onShowTask).toHaveBeenCalledExactlyOnceWith("Safari pay button");
    press("Open the preview");
    expect(open).toHaveBeenCalledExactlyOnceWith({ attemptId: "a_pay", preview });
    press(/^1 file changed/);
    expect(screen.getByRole("dialog", { name: "Changes" })).toBeVisible();
  });

  test("the terminal of the work can be opened while its computer is there", () => {
    const terminal = { coreId: "core", terminalId: "term" };
    const [attempt] = working.attempts;
    const inTerminal = localTask("Faster checkout", {
      state: "working",
      attempts: [{ ...attempt!, state: "running", lentTerminal: terminal }],
    });
    const onOpenTerminal = vi.fn();
    const first = { page: "task", taskId: "Faster checkout" } as const;
    const { unmount } = render(
      <HomePanel first={first} tasks={homeTasks([inTerminal])} onOpenTerminal={onOpenTerminal} />,
    );
    press("Open terminal");
    expect(onOpenTerminal).toHaveBeenCalledExactlyOnceWith(terminal);
    unmount();

    const away = homeTasks([inTerminal]);
    render(<HomePanel first={first} tasks={{ ...away, place: { ...away.place, live: false } }} />);
    expect(screen.queryByRole("button", { name: "Open terminal" })).toBeNull();
    expect(screen.queryByRole("button", { name: "More for Faster checkout" })).toBeNull();
  });

  test("a terminal Sigo let go of makes room for what its agent did", () => {
    const [attempt] = working.attempts;
    const botTerminal = { coreId: "core", terminalId: "term", inUse: true };
    const workAgent = "claude-code";
    const show = (more: Partial<TaskAttempt>, state: LocalTask["state"] = "working") =>
      render(
        <HomePanel
          first={{ page: "task", taskId: "Faster checkout" }}
          tasks={homeTasks([
            localTask("Faster checkout", {
              state,
              attempts: [{ ...attempt!, state: "running", workAgent, ...more }],
            }),
          ])}
          onOpenTerminal={onOpenTerminal}
          onOpenWork={onOpenWork}
        />,
      );
    const onOpenTerminal = vi.fn();
    const onOpenWork = vi.fn();

    const first = show({ botTerminal });
    expect(screen.queryByRole("button", { name: "See what it did" })).toBeNull();
    press("Open terminal");
    expect(onOpenTerminal).toHaveBeenCalledExactlyOnceWith({ coreId: "core", terminalId: "term" });
    first.unmount();

    const over = show(
      { state: "delivered", endedAt: 5000, botTerminal: { ...botTerminal, inUse: false } },
      "done",
    );
    expect(screen.queryByRole("button", { name: "Open terminal" })).toBeNull();
    press("See what it did");
    expect(onOpenWork).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        attemptId: attempt!.id,
        agent: workAgent,
        endedAt: 5000,
        title: "Faster checkout",
      }),
    );
    over.unmount();

    render(
      <HomePanel
        first={{ page: "task", taskId: "Faster checkout" }}
        tasks={homeTasks([localTask("Faster checkout", { state: "done", attempts: [attempt!] })])}
      />,
    );
    expect(screen.queryByRole("button", { name: "See what it did" })).toBeNull();
  });

  test("says that the Tasks are on a computer that cannot be reached, or could not be read", () => {
    const unread = { ...homeTasks(), tasks: undefined };
    const { unmount } = render(
      <HomePanel
        first={tasksPage}
        tasks={{ ...unread, place: { ...unread.place, live: false } }}
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "They are on Studio. Connect it to see them.",
    );
    unmount();
    const retry = vi.fn();
    render(<HomePanel first={tasksPage} tasks={{ ...unread, failed: true, retry }} />);
    press("Try again");
    expect(retry).toHaveBeenCalledOnce();
  });

  test("a Bot without Tasks leads to the message field", () => {
    const onWrite = vi.fn();
    render(<HomePanel first={tasksPage} onWrite={onWrite} />);
    press("Write to Iris");
    expect(onWrite).toHaveBeenCalledExactlyOnceWith(undefined);
  });
});

test("uses a warm conversation on its first render while both live transports are pending", async () => {
  const send = vi.fn<(request: unknown) => Promise<unknown>>(
    () => new Promise<unknown>(() => undefined),
  );
  const queryClient = createTestQueryClient();
  const client = {
    environmentKey: "local:env_local",
    outgoing,
    environmentId: iris.environmentId,
    rpc: createFakeRpcClient(send, () => new ReadableStream<unknown>()),
    snapshots: {
      readPresence: async () => null,
      readConversation: async () => null,
      readArchivePage: async () => null,
    },
  };
  const detail = botDetailQueryOptions(client, iris.id, false, () => false);
  queryClient.setQueryData<BotConversationRead>(detail.queryKey, {
    source: "live",
    conversation: { bot: iris, outsideConversations: [], decisionCards: [], documents: [] },
    main: { items: [], activeTurn: null },
  });
  const seen: (string | undefined)[] = [];
  function Conversation() {
    const model = useBotConversationSubscription(client, iris.id, {});
    const main = useOwnerConversation(
      client,
      iris.id,
      model.conversation,
      { id: model.view.bot?.ownerConversationId, source: "bot" },
      { online: true, newOperationId: () => "op1", reading: true },
    );
    seen.push(model.view.bot?.name);
    return (
      <button type="button" onClick={() => void main.outgoing.say({ text: "Hello" })}>
        {model.view.bot?.name}
      </button>
    );
  }
  const { unmount } = render(
    <QueryClientProvider client={queryClient}>
      <Conversation />
    </QueryClientProvider>,
  );
  try {
    expect(seen[0]).toBe("Iris");
    fireEvent.click(screen.getByRole("button", { name: "Iris" }));
    await waitFor(() =>
      expect(send).toHaveBeenCalledWith(
        expect.objectContaining({
          method: "SendBotMessage",
          input: expect.objectContaining({
            botId: iris.id,
            conversationId: iris.ownerConversationId,
            text: "Hello",
            operationId: "op1",
          }),
        }),
      ),
    );
  } finally {
    unmount();
    queryClient.clear();
  }
});

test("keeps the open conversation while its source changes, but never shows it for another Bot", () => {
  const queryClient = createTestQueryClient();
  const client = {
    environmentKey: "local:env_local",
    outgoing,
    environmentId: iris.environmentId,
    rpc: createFakeRpcClient(
      () => new Promise<unknown>(() => undefined),
      () => new ReadableStream<unknown>(),
    ),
    snapshots: {
      readPresence: () => new Promise<null>(() => undefined),
      readConversation: () => new Promise<null>(() => undefined),
      readArchivePage: async () => null,
    },
  };
  const detail = botDetailQueryOptions(client, iris.id, true, () => false);
  queryClient.setQueryData<BotConversationRead>(detail.queryKey, {
    source: "live",
    conversation: { bot: iris, outsideConversations: [], decisionCards: [], documents: [] },
    main: { items: [], activeTurn: null },
  });
  function Conversation({ botId, avoidWake }: { botId: string; avoidWake: boolean }) {
    const { isLoading, view } = useBotConversationSubscription(client, botId, { avoidWake });
    return <h1>{isLoading ? "Loading" : view.bot?.name}</h1>;
  }
  const page = (botId: string, avoidWake: boolean) => (
    <QueryClientProvider client={queryClient}>
      <Conversation botId={botId} avoidWake={avoidWake} />
    </QueryClientProvider>
  );
  const { rerender, unmount } = render(page(iris.id, true));
  try {
    expect(screen.getByRole("heading")).toHaveTextContent("Iris");
    rerender(page(iris.id, false));
    expect(screen.getByRole("heading")).toHaveTextContent("Iris");
    rerender(page("bot_other", false));
    expect(screen.getByRole("heading")).toHaveTextContent("Loading");
  } finally {
    unmount();
    queryClient.clear();
  }
});

test("streams a formatted reply without rendering the timeline and announces settlement once", async () => {
  const queries = createTestQueryClient();
  const { readable, writable } = new TransformStream<unknown>();
  const writer = writable.getWriter();
  const client = {
    environmentKey: "local:env_local",
    outgoing,
    environmentId: iris.environmentId,
    rpc: createFakeRpcClient(
      () => new Promise<unknown>(() => undefined),
      () => readable,
    ),
    snapshots: {
      readPresence: async () => null,
      readConversation: async () => null,
      readArchivePage: async () => null,
    },
  };
  async function emit(event: BotStreamEvent & { protocolVersion?: number }) {
    await act(async () => {
      await writer.write({ eventJson: JSON.stringify(event) });
    });
  }
  const timelineCommit = vi.fn();
  function Conversation() {
    const { conversation, view } = useBotConversationSubscription(client, iris.id, {
      includeLiveReplyParts: false,
    });
    return (
      <>
        <BotTimeline>
          <Profiler id="timeline" onRender={timelineCommit}>
            <ol>
              {view.items.map((item) => (
                <li key={item.id}>{item.kind}</li>
              ))}
            </ol>
          </Profiler>
          {view.activeTurn && (
            <>
              <BotLiveActivity conversation={conversation} turnId={view.activeTurn.turnId} />
              <BotLiveReply conversation={conversation} turnId={view.activeTurn.turnId} />
            </>
          )}
        </BotTimeline>
        <BotReplyAnnouncement conversation={conversation} botName={iris.name} />
      </>
    );
  }
  const { unmount } = render(
    <QueryClientProvider client={queries}>
      <Conversation />
    </QueryClientProvider>,
  );
  const turnId = "turn_1";
  const botId = iris.id;
  const part = { id: "reply", kind: "text", text: "# Summary\n\n**first" } as const;
  try {
    await emit({
      kind: "snapshot",
      protocolVersion: BOT_CONVERSATION_PROTOCOL_VERSION,
      revision: 1,
      environmentId: iris.environmentId,
      bots: [iris],
      conversation: {
        bot: iris,
        outsideConversations: [],
        decisionCards: [],
        documents: [],
        conversations: [
          {
            id: botId,
            scope: "main",
            title: "",
            titleSource: null,
            lastMessagePreview: iris.lastMessagePreview,
            lastMessageSeq: iris.lastMessageSeq,
            readSeq: iris.readSeq,
            unread: iris.unread,
            lastActivityAt: iris.lastActivityAt,
            archivedAt: null,
          },
        ],
        activeTurns: [
          {
            conversationId: botId,
            turnId,
            startedAt: 1,
            parts: [
              { kind: "status", id: "status", status: "tool", step: "Looking at its Tasks" },
              part,
            ],
          },
        ],
      },
    });
    const heading = await screen.findByRole("heading", { name: "Summary" });
    const now = screen.getByText("Looking at its Tasks");
    expect(now).toHaveAttribute("role", "status");
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(heading);
    selection?.removeAllRanges();
    selection?.addRange(range);
    expect(selection?.toString()).toBe("Summary");
    await emit({
      kind: "part_started",
      botId,
      conversationId: botId,
      turnId,
      revision: 2,
      startedAt: 1,
      part: {
        kind: "activity",
        id: "receipt",
        entries: [
          {
            kind: "memory_receipt",
            id: "receipt",
            after: "Review the source.",
            createdAt: 1,
          },
        ],
      },
    });
    // No list of steps is left behind: what it remembered stands under the answer.
    expect(screen.queryByText("Remembered: Review the source.")).toBeNull();
    expect(selection?.toString()).toBe("Summary");
    expect(screen.getByRole("heading", { name: "Summary" })).toBe(heading);
    expect(screen.getByText("first").closest("strong")).toBeVisible();
    const status = screen.getAllByRole("status").find((line) => line !== now);
    if (!status) throw new Error("The answer is not announced.");
    expect(status).toBeEmptyDOMElement();
    const announcements: string[] = [];
    const observer = new MutationObserver(() => {
      announcements.push(status.textContent ?? "");
    });
    observer.observe(status, { subtree: true, childList: true, characterData: true });
    try {
      timelineCommit.mockClear();
      const delta = " reply**";
      await emit({
        kind: "part_delta",
        botId,
        conversationId: botId,
        turnId,
        partId: part.id,
        offset: part.text.length,
        delta,
        revision: 2,
      });
      expect(await screen.findByText("first reply")).toBeVisible();
      expect(screen.getByRole("heading", { name: "Summary" })).toBe(heading);
      expect(timelineCommit).not.toHaveBeenCalled();
      expect(announcements).toEqual([]);

      const finished = { ...part, text: part.text + delta };
      await emit({
        kind: "part_completed",
        botId,
        conversationId: botId,
        turnId,
        part: finished,
        revision: 3,
      });
      await emit({
        kind: "conversation_item",
        botId,
        conversationId: botId,
        revision: 4,
        item: {
          kind: "assistant_message",
          id: "reply_1",
          botId,
          conversationId: botId,
          turnId,
          seq: 5,
          parts: [finished],
          createdAt: 2,
        },
      });
      await emit({
        kind: "turn_finished",
        botId,
        conversationId: botId,
        turnId,
        status: "done",
        bot: iris,
        revision: 5,
      });
      await emit({
        kind: "turn_finished",
        botId,
        conversationId: botId,
        turnId,
        status: "done",
        bot: iris,
        revision: 6,
      });
      expect(announcements).toEqual(["Iris replied."]);
    } finally {
      observer.disconnect();
    }
  } finally {
    unmount();
    queries.clear();
    await writer.close();
  }
});

describe("Import of Rules and Memory (SIGO-644)", () => {
  afterEach(() => {
    act(() => {
      toast.dismiss();
    });
  });

  function markdown(name: string, content: string): File {
    const file = new File([content], name, { type: "text/markdown" });
    if (typeof file.text !== "function")
      Object.defineProperty(file, "text", { value: async () => content });
    return file;
  }

  const choose = (...files: readonly File[]) =>
    fireEvent.change(screen.getByLabelText("Import SOUL.md or MEMORY.md files"), {
      target: { files },
    });

  test("saves both files over the text, which shows them at once", async () => {
    const saved: unknown[] = [];
    function Bot() {
      const [documents, setDocuments] = useState<readonly BotDocument[]>(irisDocuments);
      return (
        <HomePanel
          first={{ page: "rules" }}
          documents={documents}
          onSaveDocument={async (kind, content) => {
            saved.push({ kind, content });
            setDocuments((shown) =>
              shown.map((doc) => (doc.kind === kind ? { ...doc, content } : doc)),
            );
          }}
        />
      );
    }
    render(<Bot />);
    const soul = "# Imported Soul\nAlways verify before shipping.\n";
    const memory = "# Imported Memory\n- Use pnpm.\n";
    choose(markdown("soul.md", soul), markdown("MEMORY.MD", memory));
    expect(await screen.findByText("Imported 2 files")).toBeVisible();
    expect(saved).toEqual([
      { kind: "soul", content: soul },
      { kind: "memory", content: memory },
    ]);
    expect(screen.getByRole("textbox", { name: "Rules" })).toHaveValue(soul);
    press("Back to About");
    press(/^Memory/);
    expect(screen.getByRole("textbox", { name: "Memory" })).toHaveValue(memory);
  });

  test("rejects any other file, and says which one could not be saved", async () => {
    const onSaveDocument = vi
      .fn<SaveBotDocumentFn>()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("offline"));
    render(<HomePanel first={{ page: "rules" }} onSaveDocument={onSaveDocument} />);
    const rejected = "Rejected AGENTS.md. Only SOUL.md and MEMORY.md can be imported.";

    choose(markdown("AGENTS.md", "# Repo instructions\n"));
    expect(await screen.findByText(rejected)).toBeVisible();
    expect(onSaveDocument).not.toHaveBeenCalled();

    choose(markdown("SOUL.md", "# Updated Soul\n"), markdown("AGENTS.md", "# Disallowed\n"));
    expect(await screen.findByText("Imported 1 file")).toBeVisible();
    expect(onSaveDocument).toHaveBeenCalledTimes(1);

    choose(markdown("MEMORY.md", "- Fails to save\n"));
    expect(await screen.findByText("Could not save MEMORY.md. Please try again.")).toBeVisible();
  });
});

test("a chat label is isolated below its message and device messages have no label", () => {
  const message = {
    kind: "user_message" as const,
    botId: iris.id,
    conversationId: iris.id,
    turnId: "t1",
    createdAt: 1000,
    text: "Hello",
  };
  const label = "\u05d0\u05d1 (Chat)";
  render(
    <BotChatTimeline
      outgoing={noOutgoing}
      waiting={fieldWith("")}
      onRetryCard={vi.fn()}
      onOpenTask={() => undefined}
      timelineRef={{ current: null }}
      items={[
        { ...message, seq: 1, id: "m1", source: { kind: "trusted_device" } },
        { ...message, seq: 2, id: "m2", source: { kind: "chat_account", label } },
      ]}
      bot={iris}
      memory={{ documents: irisDocuments, onOpen: vi.fn(), onUndo: undefined }}
      cardsById={new Map()}
      activeTurn={null}
      taskCards={null}
      conversation={createBotConversationStore(iris.id)}
      environmentId={iris.environmentId}
      reach={{ target: homeTasks().target, online: true, computerName: "Mac mini" }}
      hasEarlierMessages={false}
      loadingEarlier={false}
      onLoadEarlier={vi.fn()}
      onOpenOutside={vi.fn()}
      onChangeModel={vi.fn()}
    />,
  );
  expect(screen.getByText(label).tagName).toBe("BDI");
  expect(screen.getAllByText("via")).toHaveLength(1);
});
