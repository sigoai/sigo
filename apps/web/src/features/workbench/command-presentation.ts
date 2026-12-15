import { bindingScopeLabel, type CommandRegistry } from "@sigo/commands";
import {
  isShortcutId,
  isTerminalEditShortcut,
  shortcutBindingScopes,
  shortcutChordLabel,
  TERMINAL_ENTRY,
  terminalExitLabel,
  webClipboardChord,
  type BindingScope,
  type DesktopTerminalExit,
  type ShortcutId,
} from "@sigo/keymap";

import { isTaskParentCommand, type TaskParentCommandId } from "../tasks/task-move-commands.ts";
import { bindingIssueLabel, type ShortcutConfiguration } from "./shortcut-configuration.ts";
import { commandTitle, type WorkbenchCommandContext } from "./workbench-commands.ts";

export type PresentedActionId =
  | ShortcutId
  | TaskParentCommandId
  | "add-phone"
  | "new-bot"
  | "show-bots";

export interface PresentedAction {
  id: PresentedActionId;
  label: string;
  scope: string;
  target: string;
  condition: string;
  unavailable: string | undefined;
  bindings: readonly string[];
  mode: "Character" | "Physical key" | "Named key" | "Host event" | undefined;
  /** Focus actions are handled directly by the terminal area. */
  local: boolean;
  editableScopes?: readonly BindingScope[] | undefined;
  bindingStatus?: string | undefined;
  searchText: string;
}

interface BindingPresentation {
  readonly configuration: ShortcutConfiguration;
  /** Running inside the desktop app. */
  readonly host: boolean;
  readonly terminalExit: DesktopTerminalExit | undefined;
}

function isPresentedActionId(id: string): id is PresentedActionId {
  return (
    isShortcutId(id) ||
    isTaskParentCommand(id) ||
    id === "add-phone" ||
    id === "new-bot" ||
    id === "show-bots"
  );
}

function searchText(action: Omit<PresentedAction, "searchText">): string {
  return [
    action.id,
    action.label,
    action.scope,
    action.target,
    action.condition,
    action.unavailable,
    action.mode,
    action.bindingStatus,
    ...action.bindings,
  ]
    .join(" ")
    .toLowerCase();
}

/** Effective binding labels, binding mode, and status for a shortcut-backed Command. */
function shortcutBindings(
  id: ShortcutId,
  { configuration, host, terminalExit }: BindingPresentation,
) {
  const { apple, platform } = configuration.environment;
  const labelPlatform = apple ? "macos" : platform === "other" ? "linux" : platform;
  const local = id === "enter-terminal-input" || id === "leave-terminal-input";
  const hostClipboard = (id === "copy" || id === "paste") && (!host || apple);
  const clipboardChord = hostClipboard ? webClipboardChord(id, apple) : undefined;
  const bindings = hostClipboard
    ? clipboardChord
      ? [shortcutChordLabel(clipboardChord, labelPlatform)]
      : []
    : local
      ? terminalExit
        ? [id === "enter-terminal-input" ? TERMINAL_ENTRY : terminalExitLabel(terminalExit)]
        : []
      : configuration.labels(id);
  const override = configuration.overrides.find((item) => item.action === id);
  const issue = configuration.effective.issues.get(id);
  const trigger = configuration.effective.bindings.find(({ action }) => action === id)?.trigger;
  const bindingStatus = issue
    ? issue.conflicts.length
      ? `Overlaps with ${issue.conflicts.map((other) => `"${commandTitle(other)}"`).join(", ")}; disabled.`
      : bindingIssueLabel[issue.reason]
    : override?.kind === "disabled"
      ? "Disabled · Unbound"
      : override?.kind === "terminal"
        ? "Passed to terminal · No app key"
        : override?.kind === "unbound"
          ? "Unbound"
          : undefined;
  const mode: PresentedAction["mode"] = bindings.length
    ? hostClipboard
      ? "Host event"
      : local || trigger?.kind === "named"
        ? "Named key"
        : trigger?.kind === "physical"
          ? "Physical key"
          : "Character"
    : undefined;
  const scope =
    override?.scope === "terminal" || (!host && bindings.length > 0 && !local)
      ? "Terminal input"
      : override?.scope === "workbench"
        ? "Workbench"
        : bindingScopeLabel(id);
  return {
    bindings,
    bindingStatus,
    mode,
    scope,
    local: local || isTerminalEditShortcut(id),
    editableScopes: configuration.supported.has(id)
      ? shortcutBindingScopes(id, configuration.environment)
      : undefined,
  };
}

/**
 * Rows for the palette Commands group and keyboard settings, generated from the registry.
 * Shortcut hints come from effective bindings (defaults plus user overrides), never from defaults alone.
 */
export function presentWorkbenchCommands(
  registry: CommandRegistry<WorkbenchCommandContext>,
  context: WorkbenchCommandContext,
  presentation: BindingPresentation,
): PresentedAction[] {
  return registry.commands.flatMap((command) => {
    const { id } = command;
    if (!isPresentedActionId(id) || command.subject !== undefined) return [];
    if (command.visible && !command.visible(context)) return [];
    const availability = command.availability(context);
    const handler = isShortcutId(id) ? context.handler(id) : undefined;
    const keys = isShortcutId(id)
      ? shortcutBindings(id, presentation)
      : {
          bindings: command.defaultBindings[context.platform].map((chord) =>
            shortcutChordLabel(chord, context.platform),
          ),
          bindingStatus: undefined,
          mode: undefined,
          scope: "Workbench",
          local: false,
          editableScopes: undefined,
        };
    const action: Omit<PresentedAction, "searchText"> = {
      id,
      label: command.label?.(context) ?? command.title,
      target: handler?.targetLabel ?? command.target ?? "",
      condition: command.condition ?? "",
      unavailable: availability.available ? undefined : availability.reason,
      ...keys,
    };
    return [{ ...action, searchText: searchText(action) }];
  });
}
