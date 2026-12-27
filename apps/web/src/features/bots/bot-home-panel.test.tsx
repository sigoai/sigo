import { createBotConversationStore, type BotConversationRead } from "@sigo/bots/client";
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
  useBotMutations,
  type LocalTaskCard,
} from "@sigo/bots/headless";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render as renderView,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { Profiler, useState, type ComponentProps, type ReactElement } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";

import { toast, Toaster } from "../../ui/index.ts";
import { ModalStackProvider } from "../../ui/modal-stack-provider.tsx";
import { createModalStackStore } from "../../ui/modal-stack-store.ts";
import { BotLiveActivity } from "./bot-activity-row.tsx";
import { BotChatTimeline } from "./bot-chat-timeline.tsx";
import { BotHomePanel as ControlledPanel } from "./bot-home-panel.tsx";
import { firstBotHomeView } from "./bot-home-view.ts";
import { BotLiveReply, BotReplyAnnouncement } from "./bot-live-reply.tsx";
import type { SaveBotDocumentFn } from "./bot-materials-section.tsx";
import { BotTimeline } from "./bot-timeline.tsx";
import { homeTasks, idleLivePreview, sampleBot } from "./testing/home-tasks.ts";

function render(ui: ReactElement) {
  const modalStackStore = createModalStackStore();
  return renderView(ui, {
    wrapper: ({ children }) => (
      <ModalStackProvider store={modalStackStore}>{children}</ModalStackProvider>
    ),
  });
}

vi.mock("../skills/bot-skills-section.tsx", () => ({
  BotSkillsSection: () => null,
}));

/** Bot home with the page's part: what it shows. */
function BotHomePanel(
  props: Omit<ComponentProps<typeof ControlledPanel>, "view" | "onViewChange" | "onWrite"> & {
    readonly onWrite?: (draft?: string) => void;
  },
) {
  const [view, setView] = useState(() => firstBotHomeView(props.tasks.tasks?.length ?? 0));
  return (
    <ControlledPanel onWrite={() => undefined} {...props} view={view} onViewChange={setView} />
  );
}

const sampleDocs: readonly BotDocument[] = [
  {
    kind: "soul",
    fileName: "SOUL.md",
    content: "# Iris",
    updatedAt: 1_000,
    updatedBy: "user",
  },
  {
    kind: "memory",
    fileName: "MEMORY.md",
    content: "- Use pnpm",
    updatedAt: 1_500,
    updatedBy: "bot",
  },
];

const localTask = (id: string, more: Partial<LocalTask>): LocalTask => ({
  id,
  botId: sampleBot.id,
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

describe("BotHomePanel Tasks & Materials tabs", () => {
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

  function show(tasks: ReturnType<typeof homeTasks>, handlers = {}) {
    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <BotHomePanel
          environmentId="env_test"
          bot={sampleBot}
          tasks={tasks}
          livePreview={idleLivePreview}
          documents={sampleDocs}
          savingDocument={false}
          updatingBot={false}
          updatingPolicy={false}
          deletingBot={false}
          onShowTask={() => undefined}
          onSaveDocument={async () => undefined}
          onTogglePause={() => undefined}
          onUpdateAutonomy={() => undefined}
          onDelete={() => undefined}
          {...handlers}
        />
      </QueryClientProvider>,
    );
  }

  test("lists Tasks by who acts next, and a press shows the cards or else the files of a Task", () => {
    const onShowTask = vi.fn();
    const accepted = localTask("Pay page", {
      ...review,
      id: "Pay page",
      title: "Pay page",
      state: "done",
      openDecisions: [],
      acceptedRevision: 2,
      revisions: review.revisions.map((revision) => ({
        ...revision,
        review: "accepted",
        answeredAt: 4_000,
      })),
    });
    const card = { kind: "review", key: "k", task: review } as unknown as LocalTaskCard;
    show(homeTasks([accepted, review, working], [card]), { onShowTask });

    expect(
      screen.getAllByRole("region").map((region) => region.getAttribute("aria-label")),
    ).toEqual(["Needs you", "Working", "Done"]);
    expect(screen.getByText(/^to review/)).toBeVisible();
    expect(screen.getByText("queued")).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: /^Safari pay button/ }));
    expect(onShowTask).toHaveBeenCalledExactlyOnceWith("Safari pay button");

    fireEvent.click(screen.getByRole("button", { name: /Pay page/ }));
    expect(screen.getByRole("dialog", { name: "Changes in r2" })).toBeVisible();
  });

  const waiting = localTask("Old payment code", {
    description: "Nobody uses it.\n\n- [ ] Tests pass",
    checklist: ["Tests pass"],
    requirementsVersion: 2,
  });

  test("a Task at work opens its words, and an edit names the version it was made from", async () => {
    const sent = vi.fn(async () => ({ task: { ...working, state: 1 } }));
    show(homeTasks([working], [], sent));
    fireEvent.click(screen.getByRole("button", { name: /Faster checkout/ }));
    const card = await screen.findByRole("region", { name: "Task: Faster checkout" });
    expect(card).toHaveTextContent("The agent at work does not get what you change here.");
    fireEvent.click(within(card).getByRole("button", { name: "Edit" }));
    fireEvent.change(within(card).getByRole("textbox", { name: "Task" }), {
      target: { value: "Fast checkout" },
    });
    fireEvent.click(within(card).getByRole("button", { name: "Save" }));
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
    show(homeTasks([waiting], [], sent), { onWrite });
    const row = screen.getByRole("button", { name: /Old payment code/ });
    fireEvent.click(row);
    fireEvent.click(await screen.findByRole("button", { name: "Tell Iris what to do\u2026" }));
    await waitFor(() =>
      expect(onWrite).toHaveBeenCalledExactlyOnceWith("About \u201cOld payment code\u201d: "),
    );
    expect(screen.queryByRole("region", { name: "Task: Old payment code" })).toBeNull();

    fireEvent.click(row);
    fireEvent.click(await screen.findByRole("button", { name: "Cancel Task\u2026" }));
    expect(sent).not.toHaveBeenCalled();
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

  test("a Task that needs you keeps its card in the conversation and has its words beside it", async () => {
    const card = { kind: "review", key: "k", task: review } as unknown as LocalTaskCard;
    const onShowTask = vi.fn();
    show(homeTasks([review], [card]), { onShowTask });
    fireEvent.click(screen.getByRole("button", { name: "Details of Safari pay button" }));
    await screen.findByRole("region", { name: "Task: Safari pay button" });
    expect(onShowTask).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Show in chat" }));
    await waitFor(() => expect(onShowTask).toHaveBeenCalledExactlyOnceWith("Safari pay button"));
  });

  test("Materials lists the results with what can be opened of them", () => {
    const open = vi.fn();
    show(homeTasks([review, coupons]), { livePreview: { busyAttemptId: undefined, open } });
    fireEvent.click(screen.getByRole("tab", { name: "Materials" }));
    expect(screen.getByRole("region", { name: "What Iris knows" })).toBeVisible();
    expect(screen.getByText("2 things it has learned")).toBeVisible();
    // Sigo captured no files of it.
    expect(screen.getByRole("button", { name: /Coupon rules/ })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Open Safari pay page" }));
    expect(open).toHaveBeenCalledExactlyOnceWith({ attemptId: "a_pay", preview });

    fireEvent.click(screen.getByRole("button", { name: /Safari pay button.*r2.*142/ }));
    expect(screen.getByRole("dialog", { name: "Changes in r2" })).toBeVisible();
  });

  test("opens one Outside conversation over Materials and stops only its turn", async () => {
    const outside = {
      id: "group_1",
      title: "The payout export times out",
      sourceLabel: "#eng (Telegram)",
      lastActivityAt: 5000,
      working: true,
      ended: false,
    };
    const reply = vi.fn(({ method }: { method: string }) => {
      if (method === "StopBotTurn") return { status: "stopped" };
      return {
        items: [
          {
            kind: "user_message",
            id: "item_1",
            botId: sampleBot.id,
            conversationId: outside.id,
            seq: 1,
            createdAt: 5000,
            payloadJson: JSON.stringify({
              speaker: "Mei",
              turnId: "turn_1",
              text: "What happened?",
              source: { kind: "untrusted", label: "#eng" },
            }),
          },
        ],
        activeTurnJson: JSON.stringify({
          conversationId: outside.id,
          turnId: "turn_1",
          startedAt: 5000,
          parts: [],
        }),
        compactedThroughSeq: 0,
      };
    });
    show(homeTasks([], [], reply), { outsideConversations: [outside] });
    fireEvent.click(screen.getByRole("button", { name: /The payout export times out/ }));
    const transcript = await screen.findByRole("region", {
      name: "Conversation in #eng (Telegram)",
    });
    expect(within(transcript).getByText("Mei")).toBeVisible();
    expect(within(transcript).getByText("What happened?")).toBeVisible();
    expect(transcript.querySelector("input, textarea, [contenteditable]")).toBeNull();
    fireEvent.click(within(transcript).getByRole("button", { name: "Stop Iris" }));
    await waitFor(() =>
      expect(reply).toHaveBeenCalledWith(
        expect.objectContaining({
          method: "StopBotTurn",
          input: { botId: sampleBot.id, conversationId: outside.id, turnId: "turn_1" },
        }),
      ),
    );
  });

  test("the saved Outside list and its recent window open offline without contacting the computer", () => {
    const outside = {
      id: "group_1",
      title: "Export",
      sourceLabel: "#eng (Telegram)",
      lastActivityAt: 5000,
      working: false,
      ended: false,
    };
    const reply = vi.fn();
    const tasks = homeTasks([], [], reply);
    show(
      { ...tasks, place: { ...tasks.place, live: false } },
      {
        outsideConversations: [outside],
        savedOutside: [
          {
            ...outside,
            compactedThroughSeq: 0,
            items: [
              {
                kind: "user_message",
                id: "item_1",
                speaker: "Mei",
                botId: sampleBot.id,
                conversationId: outside.id,
                seq: 3,
                createdAt: 5000,
                text: "This is saved",
                turnId: "turn_1",
                source: { kind: "untrusted", label: "#eng" },
              },
            ],
          },
        ],
      },
    );
    fireEvent.click(screen.getByRole("button", { name: /Export/ }));
    const transcript = screen.getByRole("region", { name: "Conversation in #eng (Telegram)" });
    expect(within(transcript).getByText("This is saved")).toBeVisible();
    expect(within(transcript).getByText("Computer offline")).toBeVisible();
    expect(within(transcript).queryByRole("button")).toBeNull();
    expect(reply).not.toHaveBeenCalled();
  });

  test("starts fresh only after confirming, and keeps the messages above the marker", async () => {
    const outside = {
      id: "group_1",
      title: "Export",
      sourceLabel: "#eng (Telegram)",
      lastActivityAt: 5000,
      working: false,
      ended: false,
    };
    const base = { botId: sampleBot.id, conversationId: outside.id, createdAt: 5000 };
    let reset = false;
    const reply = vi.fn(({ method }: { method: string }) => {
      if (method === "StartCleanBotContext") {
        reset = true;
        return {};
      }
      return {
        items: [
          {
            ...base,
            kind: "user_message",
            id: "item_1",
            seq: 1,
            payloadJson: JSON.stringify({
              speaker: "Mei",
              turnId: "turn_1",
              text: "Earlier",
              source: { kind: "untrusted", label: "#eng" },
            }),
          },
          ...(reset
            ? [
                {
                  ...base,
                  kind: "system_notice",
                  id: "item_2",
                  seq: 2,
                  payloadJson: JSON.stringify({
                    code: "context_reset",
                    text: "The Bot starts fresh here.",
                  }),
                },
              ]
            : []),
        ],
        activeTurnJson: "",
        compactedThroughSeq: reset ? 1 : 0,
      };
    });
    show(homeTasks([], [], reply), { outsideConversations: [outside] });
    fireEvent.click(screen.getByRole("button", { name: /Export/ }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Start fresh in this conversation" }),
    );
    expect(reset).toBe(false);
    expect(
      screen.getByRole("alertdialog", { name: "Start fresh in this conversation?" }),
    ).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Start fresh" }));
    expect(await screen.findByText("The Bot starts fresh here.")).toBeVisible();
    expect(screen.getByText("Earlier")).toBeVisible();
    expect(reply).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "StartCleanBotContext",
        input: { botId: sampleBot.id, conversationId: outside.id },
      }),
    );
    expect(screen.queryByRole("button", { name: "Start fresh in this conversation" })).toBeNull();
  });

  test("says that the Tasks are on a computer that cannot be reached", () => {
    show({
      ...homeTasks(undefined),
      tasks: undefined,
      place: { environmentId: "env_local", computer: "Studio", live: false },
    });
    fireEvent.click(screen.getByRole("tab", { name: "Tasks" }));
    expect(screen.getByText("They are on Studio. Connect it to see them.")).toBeVisible();
  });
});

test("uses a warm conversation on its first render while both live transports are pending", async () => {
  const send = vi.fn<(request: unknown) => Promise<unknown>>(
    () => new Promise<unknown>(() => undefined),
  );
  const queryClient = createTestQueryClient();
  const client = {
    environmentKey: "local:env_local",
    environmentId: sampleBot.environmentId,
    rpc: createFakeRpcClient(send, () => new ReadableStream<unknown>()),
    snapshots: {
      readPresence: async () => null,
      readConversation: async () => null,
      readArchivePage: async () => null,
    },
  };
  const detail = botDetailQueryOptions(client, sampleBot.id, false, () => false);
  queryClient.setQueryData<BotConversationRead>(detail.queryKey, {
    source: "live",
    conversation: {
      bot: sampleBot,
      items: [],
      outsideConversations: [],
      decisionCards: [],
      documents: [],
      activeTurn: null,
    },
  });
  const seen: (string | undefined)[] = [];
  function Conversation() {
    const model = useBotConversationSubscription(client, sampleBot.id, {});
    const mutations = useBotMutations(client, sampleBot.id, model.conversation, () => "op1");
    seen.push(model.view.bot?.name);
    return (
      <button type="button" onClick={() => mutations.markRead.mutate(4)}>
        {model.view.bot?.name}
      </button>
    );
  }
  const { unmount } = renderView(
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
          method: "MarkBotRead",
          input: { botId: sampleBot.id, conversationId: sampleBot.ownerConversationId, readSeq: 4 },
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
    environmentId: sampleBot.environmentId,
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
  const detail = botDetailQueryOptions(client, sampleBot.id, true, () => false);
  queryClient.setQueryData<BotConversationRead>(detail.queryKey, {
    source: "live",
    conversation: {
      bot: sampleBot,
      items: [],
      outsideConversations: [],
      decisionCards: [],
      documents: [],
      activeTurn: null,
    },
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
  const { rerender, unmount } = renderView(page(sampleBot.id, true));
  try {
    expect(screen.getByRole("heading")).toHaveTextContent("Iris");
    rerender(page(sampleBot.id, false));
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
    environmentId: sampleBot.environmentId,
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
    const { conversation, view } = useBotConversationSubscription(client, sampleBot.id, {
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
        <BotReplyAnnouncement conversation={conversation} botName={sampleBot.name} />
      </>
    );
  }
  const { unmount } = renderView(
    <QueryClientProvider client={queries}>
      <Conversation />
    </QueryClientProvider>,
  );
  const turnId = "turn_1";
  const botId = sampleBot.id;
  const part = { id: "reply", kind: "text", text: "# Summary\n\n**first" } as const;
  try {
    await emit({
      kind: "snapshot",
      protocolVersion: BOT_CONVERSATION_PROTOCOL_VERSION,
      revision: 1,
      environmentId: sampleBot.environmentId,
      bots: [sampleBot],
      conversation: {
        bot: sampleBot,
        items: [],
        outsideConversations: [],
        decisionCards: [],
        documents: [],
        activeTurn: {
          conversationId: botId,
          turnId,
          startedAt: 1,
          parts: [{ kind: "status", id: "status", status: "thinking" }, part],
        },
      },
    });
    const heading = await screen.findByRole("heading", { name: "Summary" });
    const liveActivity = await screen.findByRole("button", { name: /Thinking/ });
    fireEvent.click(liveActivity);
    expect(liveActivity).toHaveAttribute("aria-expanded", "true");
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
            summary: "Updated MEMORY.md",
            addedLine: "Review the source.",
            createdAt: 1,
          },
        ],
      },
    });
    expect(screen.getByText("Review the source.")).toBeVisible();
    expect(selection?.toString()).toBe("Summary");
    expect(screen.getByRole("heading", { name: "Summary" })).toBe(heading);
    expect(screen.getByText("first").closest("strong")).toBeVisible();
    const status = screen.getByRole("status");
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
        bot: sampleBot,
        revision: 5,
      });
      await emit({
        kind: "turn_finished",
        botId,
        conversationId: botId,
        turnId,
        status: "done",
        bot: sampleBot,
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

describe("BotHomePanel Materials import (SIGO-644)", () => {
  afterEach(() => {
    act(() => {
      toast.dismiss();
    });
  });

  function createMarkdownFile(name: string, content: string): File {
    const file = new File([content], name, { type: "text/markdown" });
    if (typeof file.text !== "function") {
      Object.defineProperty(file, "text", {
        value: async () => content,
      });
    }
    return file;
  }

  test("imports SOUL.md and MEMORY.md via Materials, toasts count, and immediately updates editable content", async () => {
    const savedCalls: Array<{
      readonly kind: "soul" | "memory";
      readonly content: string;
      readonly silent?: boolean | undefined;
    }> = [];

    function Harness() {
      const [docs, setDocs] = useState<readonly BotDocument[]>(sampleDocs);
      return (
        <>
          <Toaster />
          <BotHomePanel
            environmentId="env_test"
            bot={sampleBot}
            tasks={homeTasks()}
            livePreview={idleLivePreview}
            documents={docs}
            savingDocument={false}
            updatingBot={false}
            updatingPolicy={false}
            deletingBot={false}
            onShowTask={() => undefined}
            onSaveDocument={async (kind, content, options) => {
              savedCalls.push({ kind, content, silent: options?.silent });
              setDocs((prev) => [
                ...prev.filter((doc) => doc.kind !== kind),
                {
                  kind,
                  fileName: kind === "soul" ? "SOUL.md" : "MEMORY.md",
                  content,
                  updatedAt: 5_000,
                  updatedBy: "user",
                },
              ]);
            }}
            onTogglePause={() => undefined}
            onUpdateAutonomy={() => undefined}
            onDelete={() => undefined}
          />
        </>
      );
    }

    render(<Harness />);

    const importButton = screen.getByRole("button", { name: /Import SOUL\.md or MEMORY\.md/i });
    expect(importButton).toBeVisible();

    const input = document.querySelector<HTMLInputElement>(
      '[data-slot="bot-materials-import-input"]',
    );
    expect(input).not.toBeNull();
    expect(input?.multiple).toBe(true);

    const soulFile = createMarkdownFile(
      "soul.md",
      "# Imported Soul\nAlways verify before shipping.\n",
    );
    const memoryFile = createMarkdownFile("MEMORY.MD", "# Imported Memory\n- Use pnpm.\n");

    fireEvent.change(input!, { target: { files: [soulFile, memoryFile] } });

    await waitFor(() => {
      expect(savedCalls).toHaveLength(2);
    });
    expect(savedCalls).toEqual([
      {
        kind: "soul",
        content: "# Imported Soul\nAlways verify before shipping.\n",
        silent: true,
      },
      {
        kind: "memory",
        content: "# Imported Memory\n- Use pnpm.\n",
        silent: true,
      },
    ]);
    expect(await screen.findByText("Imported 2 files")).toBeVisible();

    // Verify imported SOUL.md is immediately visible and editable in Materials.
    const soulRow = document.querySelector<HTMLButtonElement>(
      '[data-slot="bot-material-row"][data-doc-kind="soul"]',
    );
    expect(soulRow).not.toBeNull();
    fireEvent.click(soulRow!);
    expect(
      document.querySelector<HTMLTextAreaElement>('[data-slot="bot-document-editor"]')?.value,
    ).toBe("# Imported Soul\nAlways verify before shipping.\n");

    fireEvent.click(screen.getByRole("button", { name: "Back to Materials" }));

    const memoryRow = document.querySelector<HTMLButtonElement>(
      '[data-slot="bot-material-row"][data-doc-kind="memory"]',
    );
    expect(memoryRow).not.toBeNull();
    fireEvent.click(memoryRow!);
    expect(
      document.querySelector<HTMLTextAreaElement>('[data-slot="bot-document-editor"]')?.value,
    ).toBe("# Imported Memory\n- Use pnpm.\n");
  });

  test("rejects AGENTS.md without calling onSaveDocument and surfaces a rejection toast", async () => {
    const onSaveDocument = vi.fn(async () => undefined);
    render(
      <>
        <Toaster />
        <BotHomePanel
          environmentId="env_test"
          bot={sampleBot}
          tasks={homeTasks()}
          livePreview={idleLivePreview}
          documents={sampleDocs}
          savingDocument={false}
          updatingBot={false}
          updatingPolicy={false}
          deletingBot={false}
          onShowTask={() => undefined}
          onSaveDocument={onSaveDocument}
          onTogglePause={() => undefined}
          onUpdateAutonomy={() => undefined}
          onDelete={() => undefined}
        />
      </>,
    );

    const input = document.querySelector<HTMLInputElement>(
      '[data-slot="bot-materials-import-input"]',
    );
    expect(input).not.toBeNull();

    fireEvent.change(input!, {
      target: { files: [createMarkdownFile("AGENTS.md", "# Repo instructions\n")] },
    });

    expect(
      await screen.findByText("Rejected AGENTS.md. Only SOUL.md and MEMORY.md can be imported."),
    ).toBeVisible();
    expect(onSaveDocument).not.toHaveBeenCalled();
  });

  test("handles mixed valid + rejected selection and surfaces save failures cleanly", async () => {
    const onSaveDocument = vi
      .fn<SaveBotDocumentFn>()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("offline"));

    render(
      <>
        <Toaster />
        <BotHomePanel
          environmentId="env_test"
          bot={sampleBot}
          tasks={homeTasks()}
          livePreview={idleLivePreview}
          documents={sampleDocs}
          savingDocument={false}
          updatingBot={false}
          updatingPolicy={false}
          deletingBot={false}
          onShowTask={() => undefined}
          onSaveDocument={onSaveDocument}
          onTogglePause={() => undefined}
          onUpdateAutonomy={() => undefined}
          onDelete={() => undefined}
        />
      </>,
    );

    const input = document.querySelector<HTMLInputElement>(
      '[data-slot="bot-materials-import-input"]',
    );
    expect(input).not.toBeNull();

    fireEvent.change(input!, {
      target: {
        files: [
          createMarkdownFile("SOUL.md", "# Updated Soul\n"),
          createMarkdownFile("AGENTS.md", "# Disallowed\n"),
        ],
      },
    });

    expect(await screen.findByText("Imported 1 file")).toBeVisible();
    expect(
      await screen.findByText("Rejected AGENTS.md. Only SOUL.md and MEMORY.md can be imported."),
    ).toBeVisible();
    expect(onSaveDocument).toHaveBeenCalledTimes(1);

    // Second import triggers a save rejection -> error toast, no success toast.
    fireEvent.change(input!, {
      target: {
        files: [createMarkdownFile("MEMORY.md", "- Fails to save\n")],
      },
    });
    expect(await screen.findByText("Could not save MEMORY.md. Please try again.")).toBeVisible();
  });
});

test("a chat label is isolated below its message and device messages have no label", () => {
  const message = {
    kind: "user_message" as const,
    botId: sampleBot.id,
    conversationId: sampleBot.id,
    turnId: "t1",
    createdAt: 1000,
    text: "Hello",
  };
  const label = "\u05d0\u05d1 (Chat)";
  render(
    <BotChatTimeline
      timelineRef={{ current: null }}
      items={[
        { ...message, seq: 1, id: "m1", source: { kind: "trusted_device" } },
        { ...message, seq: 2, id: "m2", source: { kind: "chat_account", label } },
      ]}
      bot={sampleBot}
      cardsById={new Map()}
      now={2000}
      activeTurn={null}
      taskCards={null}
      conversation={createBotConversationStore(sampleBot.id)}
      environmentId={sampleBot.environmentId}
      hasEarlierMessages={false}
      loadingEarlier={false}
      isFirstMessage={false}
      firstMessageDisabled={false}
      answerPending={false}
      onLoadEarlier={vi.fn()}
      onSendStarter={vi.fn()}
      onViewGuardrails={vi.fn()}
      onAnswer={vi.fn()}
      onOpenBotSettings={vi.fn()}
      onStartReply={vi.fn()}
      onReply={vi.fn()}
    />,
  );
  expect(screen.getByText(label).tagName).toBe("BDI");
  expect(screen.getByText("via")).toBeVisible();
});
