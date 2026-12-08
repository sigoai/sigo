import {
  DESKTOP_MENU_ACTIONS,
  isTerminalEditShortcut,
  SHORTCUT_ACTIONS,
  TERMINAL_ENTRY,
  shortcutScopeLabel,
  sidebarActionLabel,
  shortcutChordLabel,
  terminalExitLabel,
  webClipboardChord,
  shortcutBindingScopes,
  type BindingScope,
  type ShortcutId,
} from "@sigo/keymap";

import { useFocusedTerminal } from "./focused-terminal.ts";
import { bindingIssueLabel } from "./shortcut-configuration.ts";
import { useShortcutConfiguration, useShortcutTargets } from "./shortcuts.ts";
import { useWorkbench } from "./workbench-context.ts";
import { useWorkbenchOverlays } from "./workbench-overlays.tsx";

export type PresentedActionId = ShortcutId | "add-phone" | "new-bot" | "show-bots";

const ACTION_IDS = Object.keys(SHORTCUT_ACTIONS).filter((id): id is ShortcutId =>
  Object.hasOwn(SHORTCUT_ACTIONS, id),
);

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

function presentation(action: Omit<PresentedAction, "searchText">): PresentedAction {
  return {
    ...action,
    searchText: [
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
      .toLowerCase(),
  };
}

export function useActionPresentation(options?: {
  readonly canCreateBot?: boolean | undefined;
  readonly botsHidden?: boolean | undefined;
}): PresentedAction[] {
  const { host, localEnvironmentId } = useWorkbench();
  const targets = useShortcutTargets();
  const { paletteUnavailable } = useWorkbenchOverlays();
  const configuration = useShortcutConfiguration();
  const { apple, platform } = configuration.environment;
  const labelPlatform = apple ? "macos" : platform === "other" ? "linux" : platform;
  const terminal = useFocusedTerminal();
  const exit = configuration.environment.terminalExit;

  const rows = ACTION_IDS.filter((id) => platform === "macos" || !isTerminalEditShortcut(id)).map(
    (id) => {
      const [name, defaultTarget, condition] = SHORTCUT_ACTIONS[id];
      const action = targets.get(id);
      const local = id === "enter-terminal-input" || id === "leave-terminal-input";
      const edit = isTerminalEditShortcut(id);
      const hostClipboard = (id === "copy" || id === "paste") && (!host || apple);
      const nativeKeys = DESKTOP_MENU_ACTIONS.some((item) => item.id === id);
      const override = configuration.overrides.find((item) => item.action === id);
      const issue = configuration.effective.issues.get(id);
      const clipboardChord = hostClipboard ? webClipboardChord(id, apple) : undefined;
      const bindings = hostClipboard
        ? clipboardChord
          ? [shortcutChordLabel(clipboardChord, labelPlatform)]
          : []
        : local
          ? exit
            ? [id === "enter-terminal-input" ? TERMINAL_ENTRY : terminalExitLabel(exit)]
            : []
          : configuration.labels(id);
      const trigger = configuration.effective.bindings.find(({ action }) => action === id)?.trigger;
      const bindingStatus = issue
        ? issue.conflicts.length
          ? `Overlaps with ${issue.conflicts.map((other) => `"${SHORTCUT_ACTIONS[other][0]}"`).join(", ")}; disabled.`
          : bindingIssueLabel[issue.reason]
        : override?.kind === "disabled"
          ? "Disabled · Unbound"
          : override?.kind === "terminal"
            ? "Passed to terminal · No app key"
            : override?.kind === "unbound"
              ? "Unbound"
              : undefined;
      const unavailable =
        id === "command-palette"
          ? paletteUnavailable
          : local
            ? !exit
              ? "Calibrate exit key first"
              : !terminal
                ? "No active terminal"
                : undefined
            : edit
              ? terminal
                ? undefined
                : "No active terminal"
              : action?.available
                ? undefined
                : (action?.unavailableReason ??
                  ((id === "new-tab" || id === "new-terminal") && !action
                    ? "No active Space"
                    : action || nativeKeys
                      ? condition
                      : "Not available here"));
      return presentation({
        id,
        label:
          id === "toggle-sidebar" ? sidebarActionLabel(action?.sidebarCollapsed ?? false) : name,
        scope:
          override?.scope === "terminal" || (!host && bindings.length > 0 && !local)
            ? "Terminal input"
            : override?.scope === "workbench"
              ? "Workbench"
              : shortcutScopeLabel(id),
        target: action?.targetLabel ?? defaultTarget,
        condition,
        unavailable,
        bindings,
        mode: bindings.length
          ? hostClipboard
            ? "Host event"
            : local || trigger?.kind === "named"
              ? "Named key"
              : trigger?.kind === "physical"
                ? "Physical key"
                : "Character"
          : undefined,
        local: local || edit,
        editableScopes: configuration.supported.has(id)
          ? shortcutBindingScopes(id, configuration.environment)
          : undefined,
        bindingStatus,
      });
    },
  );
  if (options?.canCreateBot) {
    rows.push(
      presentation({
        id: "new-bot",
        label: "New Bot",
        scope: "Workbench",
        target: "Bots",
        condition: "Create a persistent Bot with a template or imported SOUL.md / MEMORY.md",
        unavailable: undefined,
        bindings: [],
        mode: undefined,
        local: false,
      }),
    );
  }
  if (options?.botsHidden) {
    rows.push(
      presentation({
        id: "show-bots",
        label: "Show Bots in sidebar",
        scope: "Workbench",
        target: "Sidebar",
        condition: "Restore the hidden Bots section in the sidebar",
        unavailable: undefined,
        bindings: [],
        mode: undefined,
        local: false,
      }),
    );
  }
  if (localEnvironmentId !== undefined) {
    rows.push(
      presentation({
        id: "add-phone",
        label: "Add phone",
        scope: "Workbench",
        target: "This computer",
        condition: "Requires this computer; sign in to connect",
        unavailable: undefined,
        bindings: [],
        mode: undefined,
        local: false,
      }),
    );
  }
  return rows;
}
