import {
  createCommandRegistry,
  type AnyCommand,
  type Availability,
  type CommandRegistry,
  type DefaultBindings,
  type ExecutionContext,
} from "@sigo/commands";
import {
  DESKTOP_MENU_ACTIONS,
  SHORTCUT_ACTIONS,
  desktopDefaultChords,
  isPaletteEntry,
  isShortcutId,
  isTerminalEditShortcut,
  sidebarActionLabel,
  type ShortcutId,
} from "@sigo/keymap";

/** State of the one handler registered for a shortcut-backed Command in the active Workbench. */
export interface CommandHandlerState {
  readonly available: boolean;
  readonly unavailableReason?: string | undefined;
  readonly targetLabel?: string | undefined;
  readonly sidebarCollapsed: boolean;
  run(): void | false;
}

/** Commands that only the palette surface can run (they open dialogs owned by the palette). */
export interface PaletteCommandActions {
  readonly addPhone?: (() => void) | undefined;
  readonly newBot?: (() => void) | undefined;
  readonly showBots?: (() => void) | undefined;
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
}

type WorkbenchCommand = AnyCommand<WorkbenchCommandContext>;

const NO_BINDINGS: DefaultBindings = { macos: [], windows: [], linux: [] };
const TERMINAL_FOCUS_COMMANDS = new Set<ShortcutId>([
  "enter-terminal-input",
  "leave-terminal-input",
]);
const MENU_COMMANDS = new Set<ShortcutId>(DESKTOP_MENU_ACTIONS.map(({ id }) => id));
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
    handler || MENU_COMMANDS.has(id) ? SHORTCUT_ACTIONS[id][2] : "Not available here",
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
  const [title, target, condition] = SHORTCUT_ACTIONS[id];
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
        sidebarActionLabel(context.handler(id)?.sidebarCollapsed ?? false),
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

const SHORTCUT_COMMAND_IDS = Object.keys(SHORTCUT_ACTIONS).filter(isShortcutId);

/**
 * The Workbench Command registry (ADR-0065), assembled once at startup. Migrated shortcut
 * actions keep their `ShortcutId` as Command id so stored custom bindings need no migration.
 */
export const WORKBENCH_COMMANDS: CommandRegistry<WorkbenchCommandContext> = createCommandRegistry([
  ...SHORTCUT_COMMAND_IDS.map(shortcutCommand),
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
]);
