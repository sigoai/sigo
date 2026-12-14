import { createDefaultBotGuardrails, type BotDocument, type BotSummary } from "@sigo/bots/contract";
import { render as renderView, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { describe, expect, test, vi } from "vitest";

import { createWorkbenchStores, WorkbenchStoresProvider } from "../workbench/workbench-stores.tsx";
import { BotHomePanel } from "./bot-home-panel.tsx";

function render(ui: ReactElement) {
  const stores = createWorkbenchStores();
  return renderView(ui, {
    wrapper: ({ children }) => (
      <WorkbenchStoresProvider stores={stores}>{children}</WorkbenchStoresProvider>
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

describe("BotHomePanel settings view (DeskBotChat panel=settings)", () => {
  function renderSettings(overrides: Partial<Parameters<typeof BotHomePanel>[0]> = {}) {
    const handlers = {
      onClose: vi.fn(),
      onTogglePause: vi.fn(),
      onUpdateAutonomy: vi.fn(),
      onDelete: vi.fn(),
      onOpenMigration: vi.fn(),
    };
    render(
      <BotHomePanel
        environmentId="env_test"
        bot={{ ...sampleBot, guardrails: createDefaultBotGuardrails() }}
        tasks={[]}
        documents={sampleDocs}
        savingDocument={false}
        updatingBot={false}
        updatingPolicy={false}
        deletingBot={false}
        onSelectTask={() => undefined}
        onSaveDocument={async () => undefined}
        initialSettingsOpen
        {...handlers}
        {...overrides}
      />,
    );
    return handlers;
  }

  test("shows Back, Settings, and close in the header and returns home on Back", async () => {
    const user = userEvent.setup();
    const { onClose } = renderSettings();

    expect(screen.getByRole("heading", { name: "Settings" })).toBeTruthy();
    expect(screen.queryByRole("tablist", { name: "Home" })).toBeNull();
    expect(screen.getByText("Runs on this computer")).toBeTruthy();
    for (const section of ["Autonomy", "Advanced"]) {
      expect(screen.getByRole("region", { name: section })).toBeTruthy();
    }

    await user.click(screen.getByRole("button", { name: "Collapse home" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "Back to home" }));
    expect(screen.getByRole("tablist", { name: "Home" })).toBeTruthy();
  });

  test("Pause and Delete live in the More menu, and Delete still asks for confirmation", async () => {
    const user = userEvent.setup();
    const { onTogglePause, onDelete } = renderSettings();

    await user.click(screen.getByRole("button", { name: "More actions for Iris" }));
    await user.click(screen.getByRole("menuitem", { name: "Pause Bot" }));
    expect(onTogglePause).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "More actions for Iris" }));
    await user.click(screen.getByRole("menuitem", { name: "Delete Bot" }));
    expect(onDelete).not.toHaveBeenCalled();
    const confirm = await screen.findByRole("alertdialog");
    expect(confirm.textContent).toContain("Delete Iris?");
    await user.click(screen.getByRole("button", { name: "Delete Bot" }));
    expect(onDelete).toHaveBeenCalledTimes(1);
  });

  test("a paused Bot offers Resume Bot", async () => {
    const user = userEvent.setup();
    renderSettings({ bot: { ...sampleBot, status: "paused" } });

    await user.click(screen.getByRole("button", { name: "More actions for Iris" }));
    expect(screen.getByRole("menuitem", { name: "Resume Bot" })).toBeTruthy();
  });

  test("Delegated answers is a value menu with a line describing the current level", async () => {
    const user = userEvent.setup();
    const { onUpdateAutonomy } = renderSettings();

    const trigger = screen.getByRole("button", { name: "Delegated-answer level" });
    expect(trigger.textContent).toContain("Routine questions");
    expect(
      screen.getByText("Answers routine engineering prompts for you; asks you on product choices."),
    ).toBeTruthy();

    await user.click(trigger);
    expect(
      screen.getByRole("menuitemradio", { name: "Routine questions" }).getAttribute("aria-checked"),
    ).toBe("true");
    await user.click(screen.getByRole("menuitemradio", { name: "Ask everything" }));
    expect(onUpdateAutonomy).toHaveBeenCalledWith("ask_everything");
  });

  test("Guardrails is a row with the active count that discloses the rules", async () => {
    const user = userEvent.setup();
    renderSettings();

    const toggle = screen.getByRole("button", { name: /Guardrails/ });
    expect(toggle.textContent).toContain("3 active");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(document.querySelectorAll('[data-slot="bot-guardrail-row"]')).toHaveLength(0);

    await user.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(document.querySelectorAll('[data-slot="bot-guardrail-row"]')).toHaveLength(3);
    expect(screen.getByText("No unapproved merge to main branch")).toBeTruthy();
  });

  test("Runtime environment sits under Advanced with Move…", async () => {
    const user = userEvent.setup();
    const { onOpenMigration } = renderSettings();

    const advanced = screen.getByRole("region", { name: "Advanced" });
    expect(advanced.textContent).toContain("Runtime environment");
    await user.click(screen.getByRole("button", { name: "Move…" }));
    expect(onOpenMigration).toHaveBeenCalledWith("to_cloud");
  });
});
