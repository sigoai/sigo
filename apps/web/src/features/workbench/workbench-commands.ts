import { OPEN_BOT_COMMAND, OPEN_BOT_CONVERSATION_COMMAND } from "@sigo/bots/contract";
import {
  createCommandRegistry,
  ITEM_KINDS,
  rightPanelCommandTitle,
  type AnyCommand,
  type Availability,
  type CommandRegistry,
  type DefaultBindings,
  type ExecutionContext,
  type ItemKind,
  type ItemRef,
  type ItemRefOf,
  type RightPanelSurface,
  SHORTCUT_COMMAND_COPY,
  sidebarCommandTitle,
} from "@sigo/commands";
import { OPEN_DOCUMENT_COMMAND } from "@sigo/documents/contract";
import { OPEN_COMPUTER_COMMAND } from "@sigo/environment/contract";
import {
  DESKTOP_COMMAND_IDS,
  DESKTOP_DEFAULTS,
  desktopDefaultChords,
  isPaletteEntry,
  isShortcutId,
  isTerminalEditShortcut,
  type ShortcutId,
} from "@sigo/keymap";
import { OPEN_SPACE_COMMAND } from "@sigo/layout/contract";
import { OPEN_LABEL_TASKS_COMMAND, OPEN_TASK_COMMAND } from "@sigo/tasks/contract";
import { OPEN_TERMINAL_COMMAND, OPEN_TERMINAL_RIGHT_PANE_COMMAND } from "@sigo/terminals/contract";
import { OPEN_PROJECT_COMMAND, OPEN_WORKSPACE_COMMAND } from "@sigo/workspaces/contract";

import { OPEN_SETTINGS_PAGE_COMMAND } from "../settings/settings-links.ts";
import { taskMoveCommands, type TaskParentCommands } from "../tasks/task-move-commands.ts";
import type { NamedPanePreference } from "./palette-pane-names.ts";

/** State of the one handler registered for a shortcut-backed Command in the active Workbench. */
export interface CommandHandlerState {
  readonly available: boolean;
  readonly unavailableReason?: string | undefined;
  readonly targetLabel?: string | undefined;
  readonly sidebarCollapsed: boolean;
  readonly rightPanel?: { readonly surface: RightPanelSurface; readonly open: boolean } | undefined;
  run(): void | false;
}

/** Commands that only the palette surface can run (they open dialogs owned by the palette). */
export interface PaletteCommandActions {
  readonly addPhone?: (() => void) | undefined;
  readonly newBot?: (() => void) | undefined;
  readonly showBots?: (() => void) | undefined;
}

/**
 * What item Commands delegate to. Only the Command palette provides them; elsewhere item Commands are unavailable.
 * Availability reads these at call time, so a Command that became unavailable while the palette was open never runs.
 */
export interface PaletteItemHandlers {
  readonly openSpace: (ref: ItemRefOf<"space">) => void;
  readonly openTerminal: (ref: ItemRefOf<"terminal">, namedPane?: NamedPanePreference) => void;
  readonly openBot: (ref: ItemRefOf<"bot">) => void;
  /** Declines (`false`) when the Task's route is not known on this device. */
  readonly openLabelTasks: (ref: ItemRefOf<"label">) => void;
  readonly openTask: (ref: ItemRefOf<"task">) => void | false;
  readonly taskOpenable: (ref: ItemRefOf<"task">) => boolean;
  readonly openBotConversation: (ref: ItemRefOf<"bot-conversation">) => void;
  readonly openWorkspace: (ref: ItemRefOf<"workspace">) => void;
  readonly openProject: (ref: ItemRefOf<"project">) => void;
  readonly openExplainer?: (ref: ItemRefOf<"explainer">) => void | false;
  readonly openDocument: (ref: ItemRefOf<"document">) => void;
  /** Shows the computer's Spaces and Inbox in the sidebar (the sidebar computer filter). */
  readonly openComputer: (ref: ItemRefOf<"computer">) => void;
  readonly openSettingsPage: (ref: ItemRefOf<"settings-page">) => void;
  /** Core of the main area's focused pane when it can take a terminal beside it. */
  readonly splitBeside: { readonly environmentId: string; readonly coreId: string } | undefined;
  readonly openBeside: (ref: ItemRefOf<"terminal">) => void | false;
  readonly isFavorite: (ref: ItemRef) => boolean;
  readonly toggleFavorite: (ref: ItemRef) => void;
}

export interface WorkbenchCommandContext extends ExecutionContext {
  /**
   * Handler state for a shortcut-backed Command. Presentation reads the rendered state;
   * the run path reads availability at this instant so a stale palette row cannot run.
   */
  readonly handler: (id: ShortcutId) => CommandHandlerState | undefined;
  /** Terminal input state; known where the palette presents terminal-focus Commands. */
  readonly terminalInput?: { readonly focused: boolean; readonly exitCalibrated: boolean };
  /** This client has a local computer (Add phone pairs a phone with it). */
  readonly localComputer: boolean;
  readonly botsHidden: boolean;
  readonly palette?: PaletteCommandActions;
  readonly items?: PaletteItemHandlers;
  readonly taskParentCommands?: TaskParentCommands | undefined;
  readonly moveFocusedSubTask?: (direction: -1 | 1) => void;
  readonly moveBoardTasks?: () => void;
  readonly namedPane?: NamedPanePreference;
}

type WorkbenchCommand = AnyCommand<WorkbenchCommandContext>;

const NO_BINDINGS: DefaultBindings = { macos: [], windows: [], linux: [] };
const TERMINAL_FOCUS_COMMANDS = new Set<ShortcutId>([
  "enter-terminal-input",
  "leave-terminal-input",
]);
const DESKTOP_COMMANDS = new Set<ShortcutId>(DESKTOP_COMMAND_IDS);
const PALETTE_UNAVAILABLE = "This computer's terminal directory is not available yet";

const available: Availability = { available: true };

function unavailable(reason: string): Availability {
  return { available: false, reason };
}

/** Availability of a Command whose behavior is a registered shortcut handler. */
function handlerAvailability(id: ShortcutId, context: WorkbenchCommandContext): Availability {
  const handler = context.handler(id);
  if (handler?.available) return available;
  if (isPaletteEntry(id)) return unavailable(PALETTE_UNAVAILABLE);
  if (handler?.unavailableReason) return unavailable(handler.unavailableReason);
  if ((id === "new-tab" || id === "new-terminal") && !handler)
    return unavailable("No active Space");
  return unavailable(
    handler || DESKTOP_COMMANDS.has(id) ? SHORTCUT_COMMAND_COPY[id][2] : "Not available here",
  );
}

/** Terminal-focus and legacy editing Commands are run by the terminal view, not by a handler. */
function terminalAvailability(id: ShortcutId, context: WorkbenchCommandContext): Availability {
  const input = context.terminalInput;
  if (!input) return handlerAvailability(id, context);
  if (TERMINAL_FOCUS_COMMANDS.has(id) && !input.exitCalibrated)
    return unavailable("Calibrate exit key first");
  return input.focused ? available : unavailable("No active terminal");
}

function shortcutCommand(id: ShortcutId): WorkbenchCommand {
  const [title, target, condition] = SHORTCUT_COMMAND_COPY[id];
  const terminal = TERMINAL_FOCUS_COMMANDS.has(id) || isTerminalEditShortcut(id);
  return {
    id,
    title,
    subject: undefined,
    target,
    condition,
    defaultBindings: {
      macos: desktopDefaultChords(id, "macos"),
      windows: desktopDefaultChords(id, "windows"),
      linux: desktopDefaultChords(id, "linux"),
    },
    // Legacy editing keys only exist on macOS.
    ...(isTerminalEditShortcut(id) && {
      visible: (context: WorkbenchCommandContext) => context.platform === "macos",
    }),
    ...(id === "toggle-sidebar" && {
      label: (context: WorkbenchCommandContext) =>
        sidebarCommandTitle(context.handler(id)?.sidebarCollapsed ?? false),
    }),
    ...(id === "toggle-right-panel" && {
      label: (context: WorkbenchCommandContext) => {
        const rightPanel = context.handler(id)?.rightPanel;
        return rightPanel
          ? rightPanelCommandTitle(rightPanel.surface, rightPanel.open)
          : rightPanelCommandTitle("none", false);
      },
    }),
    availability: (context) =>
      terminal ? terminalAvailability(id, context) : handlerAvailability(id, context),
    run: (context) => {
      const handler = context.handler(id);
      return handler ? handler.run() : false;
    },
  };
}

function paletteCommand(
  id: "add-phone" | "new-bot" | "show-bots",
  title: string,
  target: string,
  condition: string,
  visible: (context: WorkbenchCommandContext) => boolean,
  action: (actions: PaletteCommandActions) => (() => void) | undefined,
): WorkbenchCommand {
  return {
    id,
    title,
    subject: undefined,
    target,
    condition,
    defaultBindings: NO_BINDINGS,
    visible,
    availability: () => available,
    run: (context) => {
      const run = context.palette && action(context.palette);
      if (!run) return false;
      run();
    },
  };
}

// Item Command chords act inside the Command palette on the selected item; they are not user-rebindable,
// so these defaults are the effective bindings that rows and the action panel show.
const ENTER: DefaultBindings = { macos: ["Enter"], windows: ["Enter"], linux: ["Enter"] };
const ALTERNATE_ENTER: DefaultBindings = {
  macos: ["Meta+Enter"],
  windows: ["Ctrl+Enter"],
  linux: ["Ctrl+Enter"],
};
const FAVORITE_CHORD: DefaultBindings = {
  macos: ["Meta+Shift+f"],
  windows: ["Ctrl+Shift+f"],
  linux: ["Ctrl+Shift+f"],
};
const PALETTE_ONLY = unavailable("Available in the Command palette");

function openBesideAvailability(
  items: PaletteItemHandlers,
  ref: ItemRefOf<"terminal">,
): Availability {
  const beside = items.splitBeside;
  if (!beside) return unavailable("No focused pane to open beside");
  if (beside.environmentId !== ref.environmentId)
    return unavailable("Terminal is on another computer");
  if (beside.coreId !== ref.coreId) return unavailable("Terminal is on another core");
  return available;
}

/** Shape shared by every subject kind; the registry only passes a subject whose kind matches `subject`. */
interface AnySubjectCommand {
  readonly id: string;
  readonly title: string;
  readonly subject: ItemKind;
  readonly defaultBindings: DefaultBindings;
  label(context: WorkbenchCommandContext, ref: ItemRef): string;
  availability(context: WorkbenchCommandContext, ref: ItemRef): Availability;
  run(context: WorkbenchCommandContext, ref: ItemRef): void | false;
}

/** Id prefix of the per-kind Favorites Commands (`toggle-favorite:<kind>`). */
export const FAVORITE_COMMAND_PREFIX = "toggle-favorite:";

/** Add to or remove from Favorites; one Command per item kind because a Command has one subject kind. */
function favoriteCommand(kind: ItemKind): WorkbenchCommand {
  const command: AnySubjectCommand = {
    id: `${FAVORITE_COMMAND_PREFIX}${kind}`,
    title: "Add to Favorites",
    subject: kind,
    defaultBindings: FAVORITE_CHORD,
    label: (context, ref) =>
      context.items?.isFavorite(ref) ? "Remove from Favorites" : "Add to Favorites",
    availability: (context) => (context.items ? available : PALETTE_ONLY),
    run: (context, ref) => (context.items ? context.items.toggleFavorite(ref) : false),
  };
  return command;
}

/** `Open` on an item kind whose opening always has a place (SIGO-739); the palette provides the handler. */
function openCommand<Kind extends ItemKind>(
  id: string,
  subject: Kind,
  open: (items: PaletteItemHandlers, ref: ItemRefOf<Kind>) => void | false,
): WorkbenchCommand {
  const command: AnySubjectCommand = {
    id,
    title: "Open",
    subject,
    defaultBindings: ENTER,
    label: () => "Open",
    availability: (context) => (context.items ? available : PALETTE_ONLY),
    run: (context, ref) => {
      // The registry only passes a subject whose kind matches `subject`.
      if (!context.items || ref.kind !== subject) return false;
      return open(context.items, ref as ItemRefOf<Kind>);
    },
  };
  return command;
}

const ITEM_COMMANDS: readonly WorkbenchCommand[] = [
  {
    id: OPEN_SPACE_COMMAND,
    title: "Open",
    subject: "space",
    defaultBindings: ENTER,
    availability: (context) => (context.items ? available : PALETTE_ONLY),
    run: (context, ref: ItemRefOf<"space">) =>
      context.items ? context.items.openSpace(ref) : false,
  },
  {
    id: OPEN_TERMINAL_COMMAND,
    title: "Open",
    subject: "terminal",
    defaultBindings: ENTER,
    availability: (context) => (context.items ? available : PALETTE_ONLY),
    run: (context, ref: ItemRefOf<"terminal">) =>
      context.items ? context.items.openTerminal(ref, context.namedPane) : false,
  },
  {
    id: OPEN_TERMINAL_RIGHT_PANE_COMMAND,
    title: "Open in right pane",
    subject: "terminal",
    defaultBindings: ALTERNATE_ENTER,
    availability: (context, ref: ItemRefOf<"terminal">) =>
      context.items ? openBesideAvailability(context.items, ref) : PALETTE_ONLY,
    run: (context, ref: ItemRefOf<"terminal">) =>
      context.items ? context.items.openBeside(ref) : false,
  },
  {
    id: OPEN_BOT_COMMAND,
    title: "Open",
    subject: "bot",
    defaultBindings: ENTER,
    availability: (context) => (context.items ? available : PALETTE_ONLY),
    run: (context, ref: ItemRefOf<"bot">) => (context.items ? context.items.openBot(ref) : false),
  },
  {
    id: OPEN_TASK_COMMAND,
    title: "Open",
    subject: "task",
    defaultBindings: ENTER,
    availability: (context, ref: ItemRefOf<"task">) => {
      if (!context.items) return PALETTE_ONLY;
      return context.items.taskOpenable(ref) ? available : unavailable("Task is not loaded yet");
    },
    run: (context, ref: ItemRefOf<"task">) => (context.items ? context.items.openTask(ref) : false),
  },
  openCommand(OPEN_BOT_CONVERSATION_COMMAND, "bot-conversation", (items, ref) =>
    items.openBotConversation(ref),
  ),
  {
    id: OPEN_LABEL_TASKS_COMMAND,
    title: "Open filtered All tasks",
    subject: "label",
    defaultBindings: ENTER,
    availability: (context) => (context.items ? available : PALETTE_ONLY),
    run: (context, ref: ItemRefOf<"label">) =>
      context.items ? context.items.openLabelTasks(ref) : false,
  },
  openCommand(OPEN_WORKSPACE_COMMAND, "workspace", (items, ref) => items.openWorkspace(ref)),
  openCommand(OPEN_PROJECT_COMMAND, "project", (items, ref) => items.openProject(ref)),
  openCommand("open-explainer", "explainer", (items, ref) => items.openExplainer?.(ref)),
  openCommand(OPEN_DOCUMENT_COMMAND, "document", (items, ref) => items.openDocument(ref)),
  openCommand(OPEN_COMPUTER_COMMAND, "computer", (items, ref) => items.openComputer(ref)),
  openCommand(OPEN_SETTINGS_PAGE_COMMAND, "settings-page", (items, ref) =>
    items.openSettingsPage(ref),
  ),
  ...ITEM_KINDS.filter((kind) => kind !== "explainer" && kind !== "label").map(favoriteCommand),
];

// Every id with a default binding entry is a Command; keymap only binds keys to these ids.
const SHORTCUT_COMMAND_IDS = Object.keys(DESKTOP_DEFAULTS).filter(isShortcutId);

/**
 * The Workbench Command registry (ADR-0065), assembled once at startup. Migrated shortcut
 * actions keep their `ShortcutId` as Command id so stored custom bindings need no migration.
 */
export const WORKBENCH_COMMANDS: CommandRegistry<WorkbenchCommandContext> = createCommandRegistry([
  ...SHORTCUT_COMMAND_IDS.map(shortcutCommand),
  ...taskMoveCommands,
  paletteCommand(
    "new-bot",
    "New Bot",
    "Bots",
    "Create a persistent Bot with a template or imported SOUL.md / MEMORY.md",
    (context) => context.palette?.newBot !== undefined,
    ({ newBot }) => newBot,
  ),
  paletteCommand(
    "show-bots",
    "Show Bots in sidebar",
    "Sidebar",
    "Restore the hidden Bots section in the sidebar",
    (context) => context.botsHidden,
    ({ showBots }) => showBots,
  ),
  paletteCommand(
    "add-phone",
    "Add phone",
    "This computer",
    "Requires this computer; sign in to connect",
    (context) => context.localComputer,
    ({ addPhone }) => addPhone,
  ),
  ...ITEM_COMMANDS,
]);

/** Registry title of a Command, for copy that names it (conflicts, diagnostics, menus); unknown ids show as is. */
export function commandTitle(id: string): string {
  return WORKBENCH_COMMANDS.get(id)?.title ?? id;
}

/** Title of a subject-free Command for the current state (for example `Expand sidebar`). */
export function commandLabel(id: string, context: WorkbenchCommandContext): string {
  const command = WORKBENCH_COMMANDS.get(id);
  if (!command) return id;
  if (command.subject !== undefined || !command.label) return command.title;
  return command.label(context);
}
