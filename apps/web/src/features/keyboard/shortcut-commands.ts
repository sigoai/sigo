import {
  createCommandRegistry,
  rightPanelCommandTitle,
  SHORTCUT_COMMAND_COPY,
  sidebarCommandTitle,
  type Availability,
  type Command,
  type CommandRegistry,
  type ExecutionContext,
  type RightPanelSurface,
} from "@sigo/commands";
import {
  DESKTOP_COMMAND_IDS,
  DESKTOP_DEFAULTS,
  desktopDefaultChords,
  isPaletteEntry,
  isShortcutId,
  isTerminalEditShortcut,
  type ShortcutId,
} from "@sigo/keymap";

/** State of the one handler registered for a shortcut-backed Command. */
export interface CommandHandlerState {
  readonly available: boolean;
  readonly unavailableReason?: string | undefined;
  readonly targetLabel?: string | undefined;
  readonly sidebarCollapsed: boolean;
  readonly rightPanel?: { readonly surface: RightPanelSurface; readonly open: boolean } | undefined;
  run(): void | false;
}

export interface ShortcutCommandContext extends ExecutionContext {
  /**
   * Handler state for a shortcut-backed Command. Presentation reads the rendered state;
   * the run path reads availability at this instant so a stale palette row cannot run.
   */
  readonly handler: (id: ShortcutId) => CommandHandlerState | undefined;
  /** Terminal input state; known where shortcut commands check terminal focus. */
  readonly terminalInput?: { readonly focused: boolean; readonly exitCalibrated: boolean };
}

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

function handlerAvailability(id: ShortcutId, context: ShortcutCommandContext): Availability {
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

function terminalAvailability(id: ShortcutId, context: ShortcutCommandContext): Availability {
  const input = context.terminalInput;
  if (!input) return handlerAvailability(id, context);
  if (TERMINAL_FOCUS_COMMANDS.has(id) && !input.exitCalibrated)
    return unavailable("Calibrate exit key first");
  return input.focused ? available : unavailable("No active terminal");
}

/** Builds a Command definition for any keymap `ShortcutId`. */
export function shortcutCommand<Context extends ShortcutCommandContext>(
  id: ShortcutId,
): Command<Context, undefined> {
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
    ...(isTerminalEditShortcut(id) && {
      visible: (context: Context) => context.platform === "macos",
    }),
    ...(id === "toggle-sidebar" && {
      label: (context: Context) =>
        sidebarCommandTitle(context.handler(id)?.sidebarCollapsed ?? false),
    }),
    ...(id === "toggle-right-panel" && {
      label: (context: Context) => {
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

export const SHORTCUT_COMMAND_IDS: readonly ShortcutId[] =
  Object.keys(DESKTOP_DEFAULTS).filter(isShortcutId);

export const SHORTCUT_COMMAND_LIST: readonly Command<ShortcutCommandContext, undefined>[] =
  SHORTCUT_COMMAND_IDS.map((id) => shortcutCommand<ShortcutCommandContext>(id));

export const SHORTCUT_COMMANDS: CommandRegistry<ShortcutCommandContext> =
  createCommandRegistry(SHORTCUT_COMMAND_LIST);

/** Registry title of a shortcut Command; unknown ids fall back to the id string. */
export function shortcutCommandTitle(id: string): string {
  return SHORTCUT_COMMANDS.get(id)?.title ?? id;
}

/** Dynamic title of a shortcut Command for the current state (for example `Expand sidebar`). */
export function shortcutCommandLabel(id: string, context: ShortcutCommandContext): string {
  const command = SHORTCUT_COMMANDS.get(id);
  if (!command) return id;
  if (command.subject !== undefined || !command.label) return command.title;
  return command.label(context);
}
