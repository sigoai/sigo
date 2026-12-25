import type { BotConversationRead } from "@sigo/bots/client";
import {
  BOT_CONVERSATION_PROTOCOL_VERSION,
  type BotDecisionCardView,
  type BotDeliveryProof,
  type BotDocument,
  type BotStreamEvent,
  type BotSummary,
  type BotTask,
} from "@sigo/bots/contract";
import { botDetailQueryOptions, useBotConversationSubscription } from "@sigo/bots/headless";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render as renderView, screen, waitFor } from "@testing-library/react";
import { Profiler, useState, type ReactElement } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";

import { toast, Toaster } from "../../ui/index.ts";
import { ModalStackProvider } from "../../ui/modal-stack-provider.tsx";
import { createModalStackStore } from "../../ui/modal-stack-store.ts";
import { BotLiveActivity } from "./bot-activity-row.tsx";
import { BotHomePanel } from "./bot-home-panel.tsx";
import { BotLiveReply, BotReplyAnnouncement } from "./bot-live-reply.tsx";
import type { SaveBotDocumentFn } from "./bot-materials-section.tsx";
import { BotProofDiffDialog } from "./bot-proof-viewers.tsx";
import { BotTimeline } from "./bot-timeline.tsx";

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

const sampleBot: BotSummary = {
  id: "bot_iris",
  environmentId: "env_local",
  name: "Iris",
  preset: "issue-to-pr",
  avatar: { seed: 1, tone: 1 },
  responsibility: "Turn issues into verified PRs",
  runtime: "local",
  agentDriver: "claude-code",
  status: "active",
  createdAt: 1_000,
  updatedAt: 2_000,
  lastActivityAt: 2_000,
  lastMessagePreview: "Ready for review",
  lastMessageSeq: 4,
  readSeq: 4,
  unread: false,
  needsYouCount: 1,
  inProgressCount: 1,
  pausedAt: null,
  soulUpdatedAt: 1_000,
  soulUpdatedBy: "user",
  memoryUpdatedAt: 1_500,
  memoryUpdatedBy: "bot",
  memoryNoteCount: 2,
  autonomyLevel: "routine_questions",
  guardrails: [],
};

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

describe("BotHomePanel Tasks & Materials tabs (SIGO-373)", () => {
  test("groups Tasks into Needs you / In progress / Planned, omits empty groups, folds Done N, and scrolls on click; lists reverse-chronological Delivery evidence in Materials", () => {
    const tasks: readonly BotTask[] = [
      {
        id: "task_41",
        botId: "bot_iris",
        number: 41,
        title: "Safari pay button unresponsive",
        source: "conversation",
        acceptanceCriteria: [],
        status: "needs_you",
        attemptCount: 1,
        retryCount: 0,
        maxRetries: 2,
        read: false,
        createdAt: 1_000,
        updatedAt: 3_000,
      },
      {
        id: "task_40",
        botId: "bot_iris",
        number: 40,
        title: "Coupon stacking rules",
        source: "conversation",
        acceptanceCriteria: [],
        status: "waiting",
        waitingReason: "ci",
        attemptCount: 1,
        retryCount: 0,
        maxRetries: 2,
        read: false,
        createdAt: 1_000,
        updatedAt: 2_500,
      },
      {
        id: "task_39",
        botId: "bot_iris",
        number: 39,
        title: "Old finished task",
        source: "conversation",
        acceptanceCriteria: [],
        status: "done",
        attemptCount: 1,
        retryCount: 0,
        maxRetries: 2,
        read: true,
        createdAt: 500,
        updatedAt: 900,
        completedAt: 900,
      },
    ];

    const deliveryCard: BotDecisionCardView = {
      id: "card_41",
      botId: "bot_iris",
      taskId: "task_41",
      taskNumber: 41,
      kind: "delivery",
      status: "pending",
      version: 1,
      payload: {
        proofId: "proof_41",
        taskId: "task_41",
        taskNumber: 41,
        title: "Safari pay button unresponsive",
        summary: ["Switched to pointerup"],
        criteria: [],
        checks: ["CI passed"],
      },
      createdAt: 3_000,
      updatedAt: 3_000,
    };

    const proofs: readonly BotDeliveryProof[] = [
      {
        id: "proof_41",
        botId: "bot_iris",
        taskId: "task_41",
        taskNumber: 41,
        cardId: "card_41",
        title: "Safari pay button unresponsive",
        elapsedMs: 18 * 60_000,
        elapsedLabel: "18m elapsed",
        additions: 142,
        deletions: 38,
        summary: ["Switched to pointerup"],
        criteria: [],
        checks: ["CI passed"],
        media: [
          { id: "m1", kind: "screenshot", label: "Safari · pay page", mimeType: "image/png" },
          { id: "m2", kind: "recording", label: "Recording 0:42", mimeType: "video/webm" },
        ],
        preview: {
          state: "ready",
          title: "Live preview · pay-41",
          targetUrl: "http://127.0.0.1:4173/pay",
          environmentKind: "local",
        },
        files: [
          { path: "src/pay/pay-button.tsx", status: "modified", add: 38, del: 12, diff: "+ok" },
        ],
        totalFiles: 1,
        prLabel: "PR #10812",
        createdAt: 3_000,
        updatedAt: 3_000,
      },
    ];

    const onSelectTask = vi.fn();
    const onOpenProofDiff = vi.fn();
    const onOpenProofMedia = vi.fn();
    const onOpenProofPreview = vi.fn();

    render(
      <BotHomePanel
        environmentId="env_test"
        bot={sampleBot}
        tasks={tasks}
        decisionCards={[deliveryCard]}
        proofs={proofs}
        documents={sampleDocs}
        savingDocument={false}
        updatingBot={false}
        updatingPolicy={false}
        deletingBot={false}
        onSelectTask={onSelectTask}
        onOpenProofDiff={onOpenProofDiff}
        onOpenProofMedia={onOpenProofMedia}
        onOpenProofPreview={onOpenProofPreview}
        onSaveDocument={async () => undefined}
        onTogglePause={() => undefined}
        onUpdateAutonomy={() => undefined}
        onDelete={() => undefined}
      />,
    );

    // Needs you & In progress visible; empty Planned group omitted; Done 1 folded!
    expect(screen.getByRole("region", { name: "Needs you" })).toBeDefined();
    expect(screen.getByRole("region", { name: "In progress" })).toBeDefined();
    expect(screen.queryByRole("region", { name: "Planned" })).toBeNull();
    expect(screen.getByText("To review")).toBeDefined();
    expect(screen.getByText("Waiting CI")).toBeDefined();
    expect(screen.getByText("Done 1")).toBeDefined();
    expect(screen.queryByText("Old finished task")).toBeNull();

    // Clicking a task row scrolls conversation to that task's latest card.
    fireEvent.click(screen.getByRole("button", { name: /#41.*Safari pay button/i }));
    expect(onSelectTask).toHaveBeenCalledWith("task_41");

    // Expanding Done 1 reveals done task
    fireEvent.click(screen.getByRole("button", { name: /Done 1/i }));
    expect(screen.getByText("Old finished task")).toBeDefined();

    // Switch to Materials tab -> Delivery evidence section + Rules and memory (SOUL.md, MEMORY.md)
    fireEvent.click(screen.getByRole("tab", { name: "Materials" }));
    expect(screen.getByRole("region", { name: "Delivery evidence" })).toBeDefined();
    expect(screen.getByRole("region", { name: "Rules and memory" })).toBeDefined();
    expect(screen.getByText("SOUL.md")).toBeDefined();
    expect(screen.getByText("MEMORY.md")).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: /PR #10812 Safari pay button/i }));
    expect(onOpenProofDiff).toHaveBeenCalledWith(proofs[0]);

    fireEvent.click(screen.getByRole("button", { name: /Live preview · pay-41/i }));
    expect(onOpenProofPreview).toHaveBeenCalledWith(proofs[0]);

    fireEvent.click(screen.getByRole("button", { name: /QA screenshot \(1\), recording \(1\)/i }));
    expect(onOpenProofMedia).toHaveBeenCalledWith(proofs[0]);
  });

  test("BotProofDiffDialog renders read-only diffs, switches files, and marks binary/oversized files", () => {
    render(
      <BotProofDiffDialog
        open
        data={{
          proofId: "proof_41",
          taskNumber: 41,
          title: "Safari pay button",
          additions: 40,
          deletions: 12,
          totalFiles: 3,
          files: [
            {
              path: "src/pay/pay-button.tsx",
              status: "modified",
              add: 38,
              del: 12,
              diff: "@@ -1,2 +1,2 @@\n-onClick={pay}\n+onPointerUp={pay}",
            },
            {
              path: "assets/logo.png",
              status: "binary",
              add: 0,
              del: 0,
              binary: true,
            },
            {
              path: "dist/bundle.js",
              status: "oversized",
              add: 5000,
              del: 0,
              oversized: true,
            },
          ],
        }}
        onOpenChange={() => undefined}
      />,
    );

    expect(screen.getByText("View-only diff")).toBeDefined();
    expect(screen.getByText("+onPointerUp={pay}")).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: /assets\/logo\.png/i }));
    expect(screen.getByText(/Binary file is not shown in the diff viewer/i)).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: /dist\/bundle\.js/i }));
    expect(screen.getByText(/File diff is oversized/i)).toBeDefined();
  });
});

test("renders a warm conversation on its first render while both live transports are pending", () => {
  const queryClient = createTestQueryClient();
  const client = {
    environmentKey: "local:env_local",
    environmentId: sampleBot.environmentId,
    rpc: createFakeRpcClient(
      () => new Promise<unknown>(() => undefined),
      () => new ReadableStream<unknown>(),
    ),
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
      tasks: [],
      decisionCards: [],
      proofs: [],
      delegatedAnswers: [],
      documents: [],
      activeTurn: null,
    },
  });
  const seen: (string | undefined)[] = [];
  function Conversation() {
    const model = useBotConversationSubscription(client, sampleBot.id, {});
    seen.push(model.view.bot?.name);
    return <h1>{model.view.bot?.name}</h1>;
  }
  const { unmount } = renderView(
    <QueryClientProvider client={queryClient}>
      <Conversation />
    </QueryClientProvider>,
  );
  try {
    expect(seen[0]).toBe("Iris");
    expect(screen.getByRole("heading", { name: "Iris" })).toBeVisible();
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
      tasks: [],
      decisionCards: [],
      proofs: [],
      delegatedAnswers: [],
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
              <BotLiveActivity
                conversation={conversation}
                turnId={view.activeTurn.turnId}
                correcting={false}
                onCorrectDelegated={vi.fn()}
                onOpenTerminal={vi.fn()}
              />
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
        tasks: [],
        decisionCards: [],
        proofs: [],
        delegatedAnswers: [],
        documents: [],
        activeTurn: {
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
      await emit({ kind: "part_completed", botId, turnId, part: finished, revision: 3 });
      await emit({
        kind: "conversation_item",
        botId,
        revision: 4,
        item: {
          kind: "assistant_message",
          id: "reply_1",
          botId,
          turnId,
          seq: 5,
          parts: [finished],
          createdAt: 2,
        },
      });
      await emit({
        kind: "turn_finished",
        botId,
        turnId,
        status: "done",
        bot: sampleBot,
        revision: 5,
      });
      await emit({
        kind: "turn_finished",
        botId,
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
            tasks={[]}
            documents={docs}
            savingDocument={false}
            updatingBot={false}
            updatingPolicy={false}
            deletingBot={false}
            onSelectTask={() => undefined}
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
          tasks={[]}
          documents={sampleDocs}
          savingDocument={false}
          updatingBot={false}
          updatingPolicy={false}
          deletingBot={false}
          onSelectTask={() => undefined}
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
          tasks={[]}
          documents={sampleDocs}
          savingDocument={false}
          updatingBot={false}
          updatingPolicy={false}
          deletingBot={false}
          onSelectTask={() => undefined}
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
