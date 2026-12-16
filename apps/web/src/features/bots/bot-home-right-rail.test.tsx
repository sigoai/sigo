import type { BotDecisionCardView, BotDocument, BotSummary, BotTask } from "@sigo/bots/contract";
import { useStore } from "@sigo/state/react";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render as renderView, screen, waitFor, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { DeskShell } from "../workbench/desk-shell.tsx";
import {
  matchesBotTarget,
  resolveWorkbenchRightRailProfile,
  useBotHomeRailOpen,
} from "../workbench/right-rail-state.ts";
import { useShortcut } from "../workbench/shortcuts.ts";
import { RightRailToggleButton } from "../workbench/workbench-chrome.tsx";
import { WorkbenchContext, type Workbench } from "../workbench/workbench-context.ts";
import {
  createWorkbenchStores,
  useWorkbenchStores,
  WorkbenchStoresProvider,
} from "../workbench/workbench-stores.tsx";
import { BotChatView } from "./bot-chat-view.tsx";
import { BotHomePanel } from "./bot-home-panel.tsx";

const mockedConversation = vi.hoisted(() => ({
  current: {
    view: {
      bot: undefined as BotSummary | undefined,
      items: [] as Array<Record<string, unknown>>,
      documents: [] as readonly BotDocument[],
      tasks: [] as readonly BotTask[],
      decisionCards: [] as readonly BotDecisionCardView[],
      proofs: [],
      activeTurn: null,
      modelReadiness: undefined as { readonly state: string; readonly reason?: string } | undefined,
    },
    conversation: {
      subscribe: () => () => undefined,
      getSnapshot: () => ({ activeTurn: null }),
    },
    isLoading: false,
    failure: undefined as
      | {
          readonly kind: string;
          readonly title: string;
          readonly description: string;
          readonly retryable: boolean;
        }
      | undefined,
    retry: vi.fn(),
    readOnlySource: "live",
    offlineComputerName: undefined as string | undefined,
    offlineQueuedCount: 0,
    hasEarlierMessages: false,
    loadingEarlier: false,
    loadEarlierMessages: vi.fn(async () => undefined),
    sendMessage: { mutate: vi.fn(), isPending: false },
    stopTurn: { mutate: vi.fn(), isPending: false },
    markRead: { mutate: vi.fn(), isPending: false },
    updateBot: { mutate: vi.fn(), isPending: false },
    saveDocument: { mutateAsync: vi.fn(async () => undefined), isPending: false },
    deleteBot: { mutate: vi.fn(), isPending: false },
    answerDecision: { mutate: vi.fn(), isPending: false },
    replyDecision: { mutate: vi.fn(), isPending: false },
    correctDelegated: { mutate: vi.fn(), isPending: false },
    updatePolicy: { mutate: vi.fn(), isPending: false },
    openPreview: { mutate: vi.fn(), isPending: false },
    fetchProofDiff: vi.fn(async () => ({
      proofId: "p1",
      taskNumber: 1,
      title: "Fix",
      additions: 1,
      deletions: 0,
      totalFiles: 0,
      files: [],
    })),
  },
}));

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, ...props }: { children: ReactElement | string }) => (
    <a {...props}>{children}</a>
  ),
  useNavigate: () => vi.fn(),
  useRouter: () => undefined,
}));

vi.mock("../cloud/cloud-api.ts", () => ({
  useCloudUsage: () => ({ data: undefined, signedIn: false, isPending: false }),
}));

vi.mock("../desktop/use-desktop-bridge.ts", () => ({
  useDesktopBridge: () => undefined,
}));

vi.mock("../inbox/use-inbox-navigation.ts", () => ({
  useOpenWorkbenchTerminal: () => vi.fn(),
}));

vi.mock("../routines/routines-api.ts", () => ({
  useBotRoutines: () => ({
    claimProposalUrl: { mutate: vi.fn() },
    invalidate: vi.fn(),
  }),
}));

vi.mock("../routines/triggers-and-automations-section.tsx", () => ({
  TriggersAndAutomationsSection: () => null,
}));

vi.mock("../connectors/connected-services-section.tsx", () => ({
  ConnectedServicesSection: () => null,
  RemoteMcpServerRows: () => null,
}));

vi.mock("../skills/skills-api.ts", () => ({
  useBotSkills: () => ({ skills: [] }),
}));

vi.mock("./use-discovery-refresh.ts", () => ({
  useDiscoveryRefreshOnFocus: () => undefined,
}));

vi.mock("./bots-api.ts", () => ({
  isModelNotReadyRefusal: () => false,
  useBotAvoidWake: () => false,
  useBotConversation: () => mockedConversation.current,
}));

vi.mock("./bot-live-reply.tsx", () => ({
  BotLiveReply: () => null,
  BotReplyAnnouncement: () => null,
}));

vi.mock("./bot-migration-dialog.tsx", () => ({
  BotMigrationDialog: () => null,
}));

vi.mock("../skills/bot-skills-section.tsx", () => ({
  BotSkillsSection: () => null,
}));

vi.mock("./bot-model-settings.tsx", () => ({
  BotModelSettingsSection: () => <section data-slot="bot-model-settings">Model settings</section>,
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
  needsYouCount: 0,
  inProgressCount: 1,
  pausedAt: null,
  soulUpdatedAt: 1_000,
  soulUpdatedBy: "user",
  memoryUpdatedAt: 1_500,
  memoryUpdatedBy: "bot",
  memoryNoteCount: 2,
  autonomyLevel: "routine_questions",
  guardrails: [
    {
      id: "merge_main",
      label: "No unapproved merge to main branch",
      description: "Merging to main needs your approval.",
      nonDelegable: true,
      enabled: true,
    },
  ],
};

const secondBot: BotSummary = {
  ...sampleBot,
  id: "bot_nova",
  name: "Nova",
  avatar: { seed: 2, tone: 2 },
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

const stubWorkbench = {
  host: false,
  local: true,
  environmentId: "env_local",
  service: undefined,
  client: { target: { via: "local" } },
} as unknown as Workbench;

function renderWithStores(ui: ReactElement) {
  const stores = createWorkbenchStores();
  const queryClient = createTestQueryClient();
  return renderView(ui, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={queryClient}>
        <WorkbenchStoresProvider stores={stores}>{children}</WorkbenchStoresProvider>
      </QueryClientProvider>
    ),
  });
}

function BotDeskShellHarness({ botId }: { readonly botId: string }) {
  const { chromeStore } = useWorkbenchStores();
  const {
    open: botHomeOpen,
    toggle: toggleBotHome,
    setOpen: setBotHomeOpen,
  } = useBotHomeRailOpen();
  const botHomeBlockedFor = useStore(chromeStore, ({ botHomeBlockedFor }) => botHomeBlockedFor);
  const profile = resolveWorkbenchRightRailProfile({
    hasSidebar: true,
    coverViewOpen: false,
    legacyTerminalRoute: false,
    botPage: true,
    botFailed: matchesBotTarget(botHomeBlockedFor, { environmentId: "env_local", botId }),
    hasDirectory: true,
  });
  const rightRailOpen = profile === "bot-home" ? botHomeOpen : false;
  useShortcut("toggle-right-panel", () => {
    if (profile !== "bot-home") return false;
    toggleBotHome();
  });
  return (
    <DeskShell
      sidebar={
        <aside className="workbench-sidebar" aria-label="Sidebar">
          <div className="workbench-sidebar-inner" />
        </aside>
      }
      sidebarCollapsed={false}
      rightRailProfile={profile}
      rightRailOpen={rightRailOpen}
      onRightRailOpenChange={profile === "bot-home" ? setBotHomeOpen : undefined}
      rightAnchor={
        profile !== "none" ? <RightRailToggleButton profile={profile} open={rightRailOpen} /> : null
      }
    >
      <BotChatView environmentId="env_local" botId={botId} leading={null} />
    </DeskShell>
  );
}

describe("BotHomePanel flat surface and 44px 3-mode header (SIGO-816)", () => {
  test("renders flat on surface-ground without redundant X button, switches header across Home / Settings / Document Editor, and hides identity header outside Home", async () => {
    const onSaveDocument = vi.fn(async () => undefined);
    renderWithStores(
      <BotHomePanel
        environmentId="env_local"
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
      />,
    );

    const panel = document.querySelector<HTMLElement>('[data-slot="bot-home-panel"]');
    expect(panel).not.toBeNull();
    expect(panel).toHaveClass("workbench-right-rail-surface");
    expect(panel).not.toHaveClass("rounded-panel");
    expect(panel).not.toHaveClass("bg-surface-card");

    // No redundant Collapse home (X) button.
    expect(screen.queryByRole("button", { name: "Collapse home" })).toBeNull();

    // Mode 1 (decision 0137): the title-bar row is empty; the card holds the corner "Bot settings" gear and the
    // centered identity, and there is no "Home" title.
    const header = document.querySelector<HTMLElement>('[data-slot="bot-home-header"]');
    expect(header).not.toBeNull();
    expect(header).toHaveClass("bot-home-rail-header");
    expect(header?.childElementCount).toBe(0);
    const card = document.querySelector<HTMLElement>('[data-slot="bot-home-card"]');
    expect(card?.contains(screen.getByRole("button", { name: "Bot settings" }))).toBe(true);
    expect(screen.queryByRole("heading", { name: "Home" })).toBeNull();
    expect(screen.getByRole("tablist", { name: "Home" })).toBeVisible();
    expect(document.querySelector('[data-slot="bot-home-identity"]')).not.toBeNull();
    const scroller = document.querySelector<HTMLElement>('[data-slot="bot-home-scroll"]');
    expect(scroller).toBeVisible();
    expect(scroller?.contains(screen.getByRole("tablist", { name: "Home" }))).toBe(false);

    // Mode 2: Settings view shows Back button + "Settings" title in the card bar and hides the centered identity.
    fireEvent.click(screen.getByRole("button", { name: "Bot settings" }));
    expect(screen.getByRole("button", { name: "Back to Home" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "Settings" })).toBeVisible();
    expect(screen.queryByRole("tablist", { name: "Home" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Bot settings" })).toBeNull();
    expect(document.querySelector('[data-slot="bot-home-identity"]')).toBeNull();

    // Clicking Back to Home returns cleanly to Home view with identity header visible.
    fireEvent.click(screen.getByRole("button", { name: "Back to Home" }));
    expect(screen.getByRole("tablist", { name: "Home" })).toBeVisible();
    expect(document.querySelector('[data-slot="bot-home-identity"]')).not.toBeNull();

    // Mode 3: Document view shows Back to Materials, "Rules" with its file name, and Save in the card bar and hides identity header.
    const soulRow = document.querySelector<HTMLButtonElement>(
      '[data-slot="bot-material-row"][data-doc-kind="soul"]',
    );
    expect(soulRow).not.toBeNull();
    fireEvent.click(soulRow!);
    const bar = document.querySelector<HTMLElement>('[data-slot="bot-home-card-bar"]');
    expect(card?.contains(bar)).toBe(true);
    expect(bar?.contains(screen.getByRole("button", { name: "Back to Materials" }))).toBe(true);
    expect(bar?.contains(screen.getByRole("heading", { name: "Rules SOUL.md" }))).toBe(true);
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    expect(document.querySelector('[data-slot="bot-home-identity"]')).toBeNull();

    // Editing enables Save and marks the bar Unsaved; Back asks before discarding, then returns to Materials.
    const editor = document.querySelector<HTMLTextAreaElement>('[data-slot="bot-document-editor"]');
    expect(editor).not.toBeNull();
    fireEvent.change(editor!, { target: { value: "# Iris updated" } });
    expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
    expect(screen.getByRole("heading", { name: "Rules SOUL.md Unsaved" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Back to Materials" }));
    const discard = await screen.findByRole("alertdialog", { name: "Discard changes to Rules?" });
    fireEvent.click(within(discard).getByRole("button", { name: "Keep editing" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(editor).toHaveValue("# Iris updated");
    fireEvent.click(screen.getByRole("button", { name: "Back to Materials" }));
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Discard" }),
    );
    expect(screen.getByRole("tablist", { name: "Home" })).toBeVisible();
    expect(document.querySelector('[data-slot="bot-home-identity"]')).not.toBeNull();
  });
});

describe("BotChatView DeskShell right-rail portal integration (SIGO-816)", () => {
  beforeEach(() => {
    window.localStorage.clear();
    mockedConversation.current = {
      ...mockedConversation.current,
      isLoading: false,
      failure: undefined,
      view: {
        ...mockedConversation.current.view,
        bot: sampleBot,
        items: [],
        documents: sampleDocs,
        tasks: [],
        decisionCards: [],
        modelReadiness: undefined,
      },
    };
  });

  afterEach(() => {
    window.localStorage.clear();
  });

  test("removes local header Home button, portals BotHomePanel lazily into DeskShell right rail, hibernates on collapse with focus return, and resets state on Bot switch", () => {
    const stores = createWorkbenchStores();
    const queryClient = createTestQueryClient();
    const view = renderView(
      <QueryClientProvider client={queryClient}>
        <WorkbenchContext value={stubWorkbench}>
          <WorkbenchStoresProvider stores={stores}>
            <BotDeskShellHarness botId={sampleBot.id} />
          </WorkbenchStoresProvider>
        </WorkbenchContext>
      </QueryClientProvider>,
    );

    const shell = view.container.querySelector<HTMLElement>(".workbench-shell")!;
    const railHost = view.container.querySelector<HTMLElement>('[data-slot="right-rail-host"]')!;
    const main = screen.getByRole("main", { name: "Iris session" });

    // No local top-right Home button inside Bot chat header.
    expect(screen.queryByRole("button", { name: /^Home$/ })).toBeNull();
    // 44px header sits directly above inset session card.
    const chatHeader = view.container.querySelector<HTMLElement>('[data-slot="bot-chat-header"]');
    expect(chatHeader).toHaveClass("bot-chat-header");
    expect(main.querySelector('[data-slot="bot-session-card"]')).not.toBeNull();

    // Lazy first mount: BotHomePanel is NOT mounted before first open, yet aria-controls="#bot-home" target exists on the host.
    expect(shell).toHaveAttribute("data-right-rail", "closed");
    expect(shell).toHaveAttribute("data-right-rail-profile", "bot-home");
    expect(railHost).toHaveAttribute("id", "bot-home");
    expect(railHost.querySelector('[data-slot="bot-home-panel"]')).toBeNull();

    // Clicking centered Bot capsule opens DeskShell right rail and portals BotHomePanel into railHost (outside main) with no duplicate id.
    fireEvent.click(view.container.querySelector('[data-slot="bot-header-capsule"]')!);
    expect(shell).toHaveAttribute("data-right-rail", "open");
    expect(window.localStorage.getItem("sigo:bot-home-rail-open")).toBe("true");
    expect(document.querySelectorAll("#bot-home")).toHaveLength(1);
    const portaledPanel = railHost.querySelector<HTMLElement>('[data-slot="bot-home-panel"]');
    expect(portaledPanel).not.toBeNull();
    expect(main.querySelector('[data-slot="bot-home-panel"]')).toBeNull();

    // Switch to Tasks tab, focus a control inside Bot home, then collapse via RightRailToggleButton.
    const tasksTab = screen.getByRole("tab", { name: "Tasks" });
    fireEvent.click(tasksTab);
    expect(tasksTab).toHaveAttribute("aria-selected", "true");
    tasksTab.focus();
    expect(document.activeElement).toBe(tasksTab);

    const rightToggle = screen.getByRole("button", { name: "Hide Bot home" });
    fireEvent.click(rightToggle);
    expect(shell).toHaveAttribute("data-right-rail", "closed");
    expect(window.localStorage.getItem("sigo:bot-home-rail-open")).toBe("false");
    // Hibernated: still mounted inside railHost, marked inert & aria-hidden, focus rescued to right anchor!
    expect(railHost.querySelector('[data-slot="bot-home-panel"]')).toBe(portaledPanel);
    expect(railHost.inert).toBe(true);
    expect(portaledPanel).toHaveAttribute("aria-hidden", "true");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Show Bot home" }));

    // Reopening via persistent right anchor restores without remounting (Tasks tab preserved).
    fireEvent.click(screen.getByRole("button", { name: "Show Bot home" }));
    expect(shell).toHaveAttribute("data-right-rail", "open");
    expect(railHost.querySelector('[data-slot="bot-home-panel"]')).toBe(portaledPanel);
    expect(screen.getByRole("tab", { name: "Tasks" })).toHaveAttribute("aria-selected", "true");

    // Enter SOUL.md editor, then switch to second Bot -> internal editor state resets for new botId.
    fireEvent.click(screen.getByRole("tab", { name: "Materials" }));
    fireEvent.click(
      railHost.querySelector('[data-slot="bot-material-row"][data-doc-kind="soul"]')!,
    );
    expect(railHost.querySelector('[data-slot="bot-document-editor"]')).not.toBeNull();

    mockedConversation.current = {
      ...mockedConversation.current,
      view: { ...mockedConversation.current.view, bot: secondBot },
    };
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <WorkbenchContext value={stubWorkbench}>
          <WorkbenchStoresProvider stores={stores}>
            <BotDeskShellHarness botId={secondBot.id} />
          </WorkbenchStoresProvider>
        </WorkbenchContext>
      </QueryClientProvider>,
    );
    expect(railHost.querySelector('[data-slot="bot-document-editor"]')).toBeNull();
    expect(railHost.querySelector('[data-slot="bot-home-panel"]')).toHaveAttribute(
      "aria-label",
      "Nova home",
    );
  });

  test("portals loading skeleton while Bot is loading with bot-home open, and hides right rail + anchor on Bot failure without overwriting saved open state", () => {
    window.localStorage.setItem("sigo:bot-home-rail-open", "true");
    const stores = createWorkbenchStores();
    stores.chromeStore.setState({ botHomeOpen: true });
    const queryClient = createTestQueryClient();
    mockedConversation.current = {
      ...mockedConversation.current,
      isLoading: true,
      failure: undefined,
      view: { ...mockedConversation.current.view, bot: undefined },
    };

    const view = renderView(
      <QueryClientProvider client={queryClient}>
        <WorkbenchContext value={stubWorkbench}>
          <WorkbenchStoresProvider stores={stores}>
            <BotDeskShellHarness botId={sampleBot.id} />
          </WorkbenchStoresProvider>
        </WorkbenchContext>
      </QueryClientProvider>,
    );

    const shell = view.container.querySelector<HTMLElement>(".workbench-shell")!;
    const railHost = view.container.querySelector<HTMLElement>('[data-slot="right-rail-host"]')!;
    expect(shell).toHaveAttribute("data-right-rail", "open");
    expect(shell).toHaveAttribute("data-right-rail-profile", "bot-home");
    expect(railHost.querySelector('[data-slot="bot-home-skeleton"]')).not.toBeNull();

    // Transition to Bot load failure -> profile drops to "none", hiding rail and top-right anchor.
    mockedConversation.current = {
      ...mockedConversation.current,
      isLoading: false,
      failure: {
        kind: "not_found",
        title: "Bot is no longer available",
        description: "This Bot could not be found on its Computer.",
        retryable: false,
      },
      view: { ...mockedConversation.current.view, bot: undefined },
    };
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <WorkbenchContext value={stubWorkbench}>
          <WorkbenchStoresProvider stores={stores}>
            <BotDeskShellHarness botId={sampleBot.id} />
          </WorkbenchStoresProvider>
        </WorkbenchContext>
      </QueryClientProvider>,
    );
    expect(shell).toHaveAttribute("data-right-rail-profile", "none");
    expect(shell).not.toHaveAttribute("data-right-rail");
    expect(screen.queryByRole("button", { name: /Bot home/i })).toBeNull();
    expect(window.localStorage.getItem("sigo:bot-home-rail-open")).toBe("true");

    // Recovering restores bot-home open cleanly.
    mockedConversation.current = {
      ...mockedConversation.current,
      isLoading: false,
      failure: undefined,
      view: { ...mockedConversation.current.view, bot: sampleBot },
    };
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <WorkbenchContext value={stubWorkbench}>
          <WorkbenchStoresProvider stores={stores}>
            <BotDeskShellHarness botId={sampleBot.id} />
          </WorkbenchStoresProvider>
        </WorkbenchContext>
      </QueryClientProvider>,
    );
    expect(shell).toHaveAttribute("data-right-rail-profile", "bot-home");
    expect(shell).toHaveAttribute("data-right-rail", "open");
    const recoveredRailHost = view.container.querySelector<HTMLElement>(
      '[data-slot="right-rail-host"]',
    )!;
    expect(recoveredRailHost.querySelector('[data-slot="bot-home-panel"]')).not.toBeNull();
  });

  test("clicking View guardrails or Open model settings opens DeskShell right rail directly in Settings mode", () => {
    mockedConversation.current = {
      ...mockedConversation.current,
      view: {
        ...mockedConversation.current.view,
        bot: sampleBot,
        items: [
          {
            kind: "system_notice",
            id: "notice_created",
            botId: sampleBot.id,
            seq: 1,
            code: "created",
            text: "Iris created",
            createdAt: 1_000,
          },
        ],
        modelReadiness: {
          state: "no_model",
          reason: "no_model_configured",
        },
      },
    };
    const stores = createWorkbenchStores();
    const queryClient = createTestQueryClient();
    const view = renderView(
      <QueryClientProvider client={queryClient}>
        <WorkbenchContext value={stubWorkbench}>
          <WorkbenchStoresProvider stores={stores}>
            <BotDeskShellHarness botId={sampleBot.id} />
          </WorkbenchStoresProvider>
        </WorkbenchContext>
      </QueryClientProvider>,
    );

    const shell = view.container.querySelector<HTMLElement>(".workbench-shell")!;
    const railHost = view.container.querySelector<HTMLElement>('[data-slot="right-rail-host"]')!;
    expect(shell).toHaveAttribute("data-right-rail", "closed");

    // First-turn onboarding shows View guardrails button.
    const guardrailsLine = view.container.querySelector(
      '[data-slot="bot-first-message-guardrails"]',
    );
    expect(guardrailsLine).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "View" }));

    expect(shell).toHaveAttribute("data-right-rail", "open");
    expect(railHost.querySelector('[data-slot="bot-home-panel"]')).not.toBeNull();
    expect(screen.getByRole("heading", { name: "Settings" })).toBeVisible();
    expect(railHost.querySelector('[data-slot="bot-home-identity"]')).toBeNull();

    // Closing resets Settings so reopening via toggle lands on Home view.
    fireEvent.click(screen.getByRole("button", { name: "Hide Bot home" }));
    expect(shell).toHaveAttribute("data-right-rail", "closed");
    fireEvent.click(screen.getByRole("button", { name: "Show Bot home" }));
    expect(screen.getByRole("tablist", { name: "Home" })).toBeVisible();
    expect(railHost.querySelector('[data-slot="bot-home-identity"]')).not.toBeNull();

    // Close again, then click Open model settings on BotModelFix -> opens straight into Settings!
    fireEvent.click(screen.getByRole("button", { name: "Hide Bot home" }));
    expect(shell).toHaveAttribute("data-right-rail", "closed");
    fireEvent.click(screen.getByRole("button", { name: "Open model settings" }));
    expect(shell).toHaveAttribute("data-right-rail", "open");
    expect(screen.getByRole("heading", { name: "Settings" })).toBeVisible();
    expect(railHost.querySelector('[data-slot="bot-home-identity"]')).toBeNull();
  });

  test("resets Settings state when switching Bot A -> Bot B -> Bot A while Bot home remains open", () => {
    const stores = createWorkbenchStores();
    const queryClient = createTestQueryClient();
    const renderBot = (bot: BotSummary) => {
      mockedConversation.current = {
        ...mockedConversation.current,
        view: { ...mockedConversation.current.view, bot },
      };
      return (
        <QueryClientProvider client={queryClient}>
          <WorkbenchContext value={stubWorkbench}>
            <WorkbenchStoresProvider stores={stores}>
              <BotDeskShellHarness botId={bot.id} />
            </WorkbenchStoresProvider>
          </WorkbenchContext>
        </QueryClientProvider>
      );
    };

    const view = renderView(renderBot(sampleBot));
    const railHost = view.container.querySelector<HTMLElement>('[data-slot="right-rail-host"]')!;

    // Open Bot home on Bot A (Iris) and navigate into Settings.
    fireEvent.click(screen.getByRole("button", { name: "Show Bot home" }));
    fireEvent.click(screen.getByRole("button", { name: "Bot settings" }));
    expect(screen.getByRole("heading", { name: "Settings" })).toBeVisible();
    expect(railHost.querySelector('[data-slot="bot-home-identity"]')).toBeNull();

    // Switch to Bot B (Nova) while Bot home remains open -> shows Nova Home.
    view.rerender(renderBot(secondBot));
    expect(screen.getByRole("tablist", { name: "Home" })).toBeVisible();
    expect(railHost.querySelector('[data-slot="bot-home-identity"]')).not.toBeNull();

    // Switch back to Bot A (Iris) -> must land on Iris Home, not stale Settings!
    view.rerender(renderBot(sampleBot));
    expect(screen.getByRole("tablist", { name: "Home" })).toBeVisible();
    expect(screen.queryByRole("heading", { name: "Settings" })).toBeNull();
    expect(railHost.querySelector('[data-slot="bot-home-identity"]')).not.toBeNull();
  });

  test("omits aria-controls on header capsule when rendered standalone outside DeskShell", () => {
    const stores = createWorkbenchStores();
    const queryClient = createTestQueryClient();
    const view = renderView(
      <QueryClientProvider client={queryClient}>
        <WorkbenchContext value={stubWorkbench}>
          <WorkbenchStoresProvider stores={stores}>
            <BotChatView environmentId="env_local" botId={sampleBot.id} leading={null} />
          </WorkbenchStoresProvider>
        </WorkbenchContext>
      </QueryClientProvider>,
    );

    const capsule = view.container.querySelector<HTMLButtonElement>(
      '[data-slot="bot-header-capsule"]',
    )!;
    expect(capsule).not.toHaveAttribute("aria-controls");
    expect(document.getElementById("bot-home")).toBeNull();
  });
});
