import { createDefaultBotGuardrails, type BotDocument, type BotSummary } from "@sigo/bots/contract";
import { render as renderView, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { describe, expect, test, vi } from "vitest";

import { ModalStackProvider } from "../../ui/modal-stack-provider.tsx";
import { createModalStackStore } from "../../ui/modal-stack-store.ts";
import { BotHomePanel } from "./bot-home-panel.tsx";
import { homeTasks, idleLivePreview } from "./testing/home-tasks.ts";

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

vi.mock("./bot-model-settings.tsx", () => ({
  BotModelSettingsSection: () => null,
}));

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

describe("BotHomePanel settings view (DeskBotMaterials view=settings)", () => {
  function renderSettings(overrides: Partial<Parameters<typeof BotHomePanel>[0]> = {}) {
    const handlers = {
      onTogglePause: vi.fn(),
      onUpdateAutonomy: vi.fn(),
      onDelete: vi.fn(),
      onOpenMigration: vi.fn(),
    };
    const onViewChange = vi.fn();
    render(
      <BotHomePanel
        environmentId="env_test"
        bot={{ ...sampleBot, guardrails: createDefaultBotGuardrails() }}
        tasks={homeTasks()}
        livePreview={idleLivePreview}
        documents={sampleDocs}
        savingDocument={false}
        updatingBot={false}
        updatingPolicy={false}
        deletingBot={false}
        onShowTask={() => undefined}
        onSaveDocument={async () => undefined}
        view={{ tab: "settings" }}
        onViewChange={onViewChange}
        onWrite={() => undefined}
        {...handlers}
        {...overrides}
      />,
    );
    return { ...handlers, onViewChange };
  }

  test("Settings is one of three tabs, which the arrow keys move between", async () => {
    const user = userEvent.setup();
    const { onViewChange } = renderSettings();

    const settings = screen.getByRole("tab", { name: "Settings", selected: true });
    for (const section of ["Working alone", "Computer"]) {
      expect(screen.getByRole("region", { name: section })).toBeTruthy();
    }
    settings.focus();
    await user.keyboard("{ArrowRight}");
    expect(onViewChange).toHaveBeenLastCalledWith({ tab: "tasks" });
    await user.click(screen.getByRole("tab", { name: "Materials" }));
    expect(onViewChange).toHaveBeenLastCalledWith({ tab: "materials" });
  });

  test("Pause and Delete live in the More menu, and Delete still asks for confirmation", async () => {
    const user = userEvent.setup();
    const { onTogglePause, onDelete } = renderSettings();

    await user.click(screen.getByRole("button", { name: "More for Iris" }));
    await user.click(screen.getByRole("menuitem", { name: "Pause Bot" }));
    expect(onTogglePause).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "More for Iris" }));
    await user.click(screen.getByRole("menuitem", { name: "Delete Bot" }));
    expect(onDelete).not.toHaveBeenCalled();
    const confirm = await screen.findByRole("alertdialog");
    expect(confirm.textContent).toContain("Delete Iris?");
    expect(confirm.textContent).toContain(
      "Its Tasks are assigned to you. Work in progress continues.",
    );
    await user.click(screen.getByRole("button", { name: "Delete Bot" }));
    expect(onDelete).toHaveBeenCalledTimes(1);
  });

  test("the conversation can be forgotten from the Working alone group, after a question", async () => {
    const onStartFresh = vi.fn();
    renderSettings({ onStartFresh });
    const group = within(screen.getByRole("region", { name: "Working alone" }));
    expect(group.getByText("Iris remembers it")).toBeTruthy();
    await userEvent.click(group.getByRole("button", { name: "Start fresh…" }));
    expect(onStartFresh).toHaveBeenCalledOnce();
  });

  test("a paused Bot offers Resume Bot", async () => {
    const user = userEvent.setup();
    renderSettings({ bot: { ...sampleBot, status: "paused" } });

    await user.click(screen.getByRole("button", { name: "More for Iris" }));
    expect(screen.getByRole("menuitem", { name: "Resume Bot" })).toBeTruthy();
  });

  test("whom an agent asks has two levels", async () => {
    const user = userEvent.setup();
    const { onUpdateAutonomy } = renderSettings();

    const group = screen.getByRole("region", { name: "Working alone" });
    expect(group.textContent).toContain(
      "Iris answers your agents for you. The agent keeps your access; Sigo does not sandbox it.",
    );
    await user.click(screen.getByRole("button", { name: "When an agent asks: Answer for me" }));
    expect(screen.getAllByRole("menuitemradio")).toHaveLength(2);
    await user.click(screen.getByRole("menuitemradio", { name: /^Ask me everything/ }));
    expect(onUpdateAutonomy).toHaveBeenCalledWith("ask_everything");
  });

  test("What Sigo guarantees is a page with a way back to Settings", async () => {
    const user = userEvent.setup();
    const { onViewChange } = renderSettings();
    await user.click(screen.getByRole("button", { name: "What Sigo guarantees" }));
    expect(onViewChange).toHaveBeenLastCalledWith({ tab: "settings", page: "guarantees" });

    const page = renderSettings({ view: { tab: "settings", page: "guarantees" } });
    expect(screen.getByRole("heading", { name: "What Sigo guarantees" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Sigo cannot make sure" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Back to Settings" }));
    expect(page.onViewChange).toHaveBeenLastCalledWith({ tab: "settings" });
  });

  test("Always asks you first counts the rules and shows them", async () => {
    const user = userEvent.setup();
    renderSettings();

    const toggle = screen.getByRole("button", { name: /^Always asks you first/ });
    expect(toggle.textContent).toContain("2 things");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(document.querySelectorAll('[data-slot="bot-guardrail-row"]')).toHaveLength(0);

    await user.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(document.querySelectorAll('[data-slot="bot-guardrail-row"]')).toHaveLength(2);
    expect(screen.getByText("No unapproved merge to main branch")).toBeTruthy();
  });

  test("Works on names the computer and offers Move…", async () => {
    const user = userEvent.setup();
    const { onOpenMigration } = renderSettings();

    const computer = screen.getByRole("region", { name: "Computer" });
    expect(computer.textContent).toContain("Works on");
    expect(computer.textContent).toContain("This computer");
    await user.click(screen.getByRole("button", { name: "Move…" }));
    expect(onOpenMigration).toHaveBeenCalledWith("to_cloud");
  });
});
