import type { BotDocument, BotSummary } from "@sigo/bots/contract";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render as renderView, screen } from "@testing-library/react";
import { useState, type ComponentProps, type ReactElement } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";

import { Toaster } from "../../ui/index.ts";
import { ModalStackProvider } from "../../ui/modal-stack-provider.tsx";
import { createModalStackStore } from "../../ui/modal-stack-store.ts";
import { forgetBotWorkOf } from "./bot-drafts.ts";
import { BotHomePanel as ControlledPanel } from "./bot-home-panel.tsx";
import type { BotHomeView } from "./bot-home-view.ts";
import type { SaveBotDocumentFn } from "./bot-materials-section.tsx";
import { homeTasks, idleLivePreview } from "./testing/home-tasks.ts";

function render(ui: ReactElement) {
  const modalStackStore = createModalStackStore();
  return renderView(ui, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={createTestQueryClient()}>
        <ModalStackProvider store={modalStackStore}>{children}</ModalStackProvider>
      </QueryClientProvider>
    ),
  });
}

vi.mock("../skills/bot-skills-section.tsx", () => ({
  BotSkillsSection: () => null,
}));

function BotHomePanel(
  props: Omit<ComponentProps<typeof ControlledPanel>, "view" | "onViewChange" | "onWrite">,
) {
  const [view, setView] = useState<BotHomeView>({ tab: "materials" });
  return (
    <ControlledPanel {...props} view={view} onViewChange={setView} onWrite={() => undefined} />
  );
}

afterEach(() => forgetBotWorkOf(undefined));

const sampleBot: BotSummary = {
  id: "bot_iris",
  ownerConversationId: "bot_iris",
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
  autonomyLevel: "answer_for_me",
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

describe("Rules and Memory", () => {
  const editor = () => screen.getByRole("textbox", { name: "Rules" });
  const openRules = () => fireEvent.click(screen.getByRole("button", { name: /^Rules/ }));
  const back = () => fireEvent.click(screen.getByRole("button", { name: "Back to Materials" }));

  function panel(bot: BotSummary, onSaveDocument: SaveBotDocumentFn, docs = sampleDocs) {
    return (
      <>
        <Toaster />
        <BotHomePanel
          key={bot.id}
          environmentId="env_test"
          bot={bot}
          tasks={homeTasks()}
          livePreview={idleLivePreview}
          documents={docs}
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
      </>
    );
  }

  test("an unsaved change outlives the page, the tab and a visit to another Bot", () => {
    const save = vi.fn<SaveBotDocumentFn>(async () => undefined);
    const { rerender } = render(panel(sampleBot, save));
    openRules();
    fireEvent.change(editor(), { target: { value: "# Iris\nAsk first." } });
    back();
    expect(screen.getByRole("button", { name: /^Rules.*Unsaved/ })).toBeVisible();
    fireEvent.click(screen.getByRole("tab", { name: "Tasks" }));

    rerender(panel({ ...sampleBot, id: "bot_other", name: "Nova" }, save));
    openRules();
    expect(editor()).toHaveValue("# Iris");

    rerender(panel(sampleBot, save));
    openRules();
    expect(editor()).toHaveValue("# Iris\nAsk first.");
    expect(save).not.toHaveBeenCalled();
  });

  test("a save that fails keeps the text, and says so", async () => {
    const save = vi.fn<SaveBotDocumentFn>().mockRejectedValueOnce(new Error("offline"));
    render(panel(sampleBot, save));
    openRules();
    fireEvent.change(editor(), { target: { value: "New rules" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText(/^Could not save Rules\./)).toBeVisible();
    expect(editor()).toHaveValue("New rules");
    expect(screen.getByText("Unsaved")).toBeVisible();
  });

  test("says when the document changed meanwhile, and Discard shows the newer one", () => {
    const save = vi.fn<SaveBotDocumentFn>(async () => undefined);
    const { rerender } = render(panel(sampleBot, save));
    openRules();
    fireEvent.change(editor(), { target: { value: "Mine" } });
    const newer = sampleDocs.map((doc) => Object.assign({}, doc, { content: "Theirs" }));
    rerender(panel(sampleBot, save, newer));
    expect(editor()).toHaveValue("Mine");
    expect(screen.getByText(/^Rules changed after you began to write/)).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "Discard…" }));
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(editor()).toHaveValue("Theirs");
    expect(screen.queryByText("Unsaved")).toBeNull();
  });

  test("a save that ends gives the keyboard to the text only if nobody moved on", async () => {
    let finish = () => undefined as void;
    const save = vi.fn<SaveBotDocumentFn>(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    render(
      <>
        <input aria-label="Message Iris" />
        {panel(sampleBot, save)}
      </>,
    );
    openRules();
    const saveText = (value: string) => {
      fireEvent.change(editor(), { target: { value } });
      const button = screen.getByRole("button", { name: "Save" });
      button.focus();
      fireEvent.click(button);
    };

    saveText("One");
    await act(async () => finish());
    expect(editor()).toHaveFocus();

    saveText("Two");
    screen.getByRole("textbox", { name: "Message Iris" }).focus();
    await act(async () => finish());
    expect(screen.getByRole("textbox", { name: "Message Iris" })).toHaveFocus();
  });
});
