// Pure Shortcut Diagnostic evaluation and Keyboard Preferences backup import preview
// (`SIGO-244-shortcut-diagnostic.md`, `DP-113`, `DP-117`).
import { SHORTCUT_COMMAND_COPY } from "@sigo/commands";
import {
  DESKTOP_COMMAND_IDS,
  desktopPageZoomAction,
  isHardProtectedShortcut,
  matchesTerminalEntry,
  parseKeyboardPreferencesBackup,
  reservedByHost,
  shortcutTriggerLabel,
  TERMINAL_EDIT_SHORTCUTS,
  type EffectiveShortcutBindings,
  type KeyboardPreferences,
  type ShortcutId,
  type ShortcutOverride,
  type ShortcutPress,
  type ShortcutTrigger,
} from "@sigo/keymap";

import {
  buildNshKeymapSpecs,
  buildTerminalEditBindings,
  defaultNshKeystrokes,
  MACOS_DESKTOP_ENVIRONMENT,
  resolveDesktopBindings,
  shortcutTriggerToNshKeystroke,
} from "./nsh-keymap.ts";

export type DiagnosticPreviewContext = "workbench" | "terminal-output" | "terminal-input";

export interface DiagnosticEvaluation {
  readonly chord: string;
  readonly owner: "app" | "terminal" | "host";
  readonly actionTitle: string;
  readonly executable: boolean;
}

/**
 * Evaluates a trial key press inside Shortcut Diagnostic without executing actions or mutating
 * preferences (`SIGO-244-shortcut-diagnostic.md`, `DP-117`).
 */
export function evaluateShortcutDiagnostic(
  press: ShortcutPress,
  context: DiagnosticPreviewContext,
  effective: EffectiveShortcutBindings,
): DiagnosticEvaluation | undefined {
  if (isHardProtectedShortcut(press)) return undefined;
  const isModifierOnly = /^(?:Alt|Control|Shift|Meta)(?:Left|Right)?$/.test(press.code);
  if (isModifierOnly) return undefined;

  const modifiers: ShortcutTrigger["modifiers"] = [];
  if (press.ctrlKey) modifiers.push("Control");
  if (press.altKey) modifiers.push("Alt");
  if (press.shiftKey) modifiers.push("Shift");
  if (press.metaKey) modifiers.push("Meta");

  const trigger: ShortcutTrigger =
    press.key.length === 1
      ? { kind: "character", key: press.key.toLowerCase(), modifiers }
      : { kind: "named", key: press.key, modifiers };
  const chord = shortcutTriggerLabel(trigger, true);

  if (
    press.key === "Escape" &&
    press.shiftKey &&
    !press.ctrlKey &&
    !press.altKey &&
    !press.metaKey
  ) {
    return {
      chord: "Shift+Escape",
      owner: "app",
      actionTitle: "Back to output area",
      executable: context === "terminal-input",
    };
  }

  if (
    reservedByHost(press, MACOS_DESKTOP_ENVIRONMENT) ||
    (context !== "terminal-input" && desktopPageZoomAction(press, true) !== undefined)
  ) {
    return {
      chord,
      owner: "host",
      actionTitle: "Handled by host",
      executable: false,
    };
  }

  const nshKey = shortcutTriggerToNshKeystroke(trigger);
  if (nshKey) {
    const specs = buildNshKeymapSpecs(effective);
    const matched = specs.find((spec) => spec.keystroke === nshKey);
    if (matched) {
      const executable =
        matched.scope === "application" ||
        (matched.scope === "workbench" && context === "workbench") ||
        (matched.scope === "terminal" && context === "terminal-input");
      return {
        chord,
        owner: "app",
        actionTitle: SHORTCUT_COMMAND_COPY[matched.action][0],
        executable,
      };
    }
  }

  const terminalKey = terminalKeyAt(press, nshKey, context, effective);
  if (terminalKey) {
    return {
      chord,
      owner: "app",
      actionTitle: SHORTCUT_COMMAND_COPY[terminalKey.action][0],
      executable: terminalKey.executable,
    };
  }

  return {
    chord,
    owner: "terminal",
    actionTitle: "Passed to terminal",
    executable: context === "terminal-input",
  };
}

/** The action of a key that a focused terminal takes itself, so that is not in the app's keymap. */
function terminalKeyAt(
  press: ShortcutPress,
  nshKey: string | undefined,
  context: DiagnosticPreviewContext,
  effective: EffectiveShortcutBindings,
): { readonly action: ShortcutId; readonly executable: boolean } | undefined {
  if (matchesTerminalEntry(press)) {
    // While the person types, Enter belongs to the program.
    return context === "terminal-output"
      ? { action: "enter-terminal-input", executable: true }
      : undefined;
  }
  const edited = buildTerminalEditBindings(effective).find(({ keystroke }) => keystroke === nshKey);
  const edit = TERMINAL_EDIT_SHORTCUTS.find((id) => id === edited?.action);
  if (edit) return { action: edit, executable: context === "terminal-input" };
  // The Enter keys of search work only in the search field.
  const step = (["search-next", "search-previous"] as const).find(
    (action) => press.metaKey && nshKey && defaultNshKeystrokes(action).includes(nshKey),
  );
  return step && { action: step, executable: context !== "workbench" };
}

export interface BackupImportPreview {
  readonly status: "ready" | "size" | "version" | "entries" | "invalid";
  readonly preferences?: KeyboardPreferences;
  readonly unknownActions: readonly string[];
  readonly conflictActions: readonly ShortcutId[];
}

const IMPORTABLE_IDS: readonly ShortcutId[] = [...DESKTOP_COMMAND_IDS, ...TERMINAL_EDIT_SHORTCUTS];

export function previewKeyboardBackupImport(rawJson: string): BackupImportPreview {
  const parsed = parseKeyboardPreferencesBackup(rawJson);
  if (parsed.status !== "ready") {
    return { status: parsed.status, unknownActions: [], conflictActions: [] };
  }
  const knownOverrides: ShortcutOverride[] = [];
  const unknownActions: string[] = [];
  for (const entry of parsed.value.bindings) {
    const known = IMPORTABLE_IDS.find((id) => id === entry.action);
    if (!known) {
      unknownActions.push(entry.action);
      continue;
    }
    knownOverrides.push({ ...entry, action: known });
  }
  const preferences: KeyboardPreferences = {
    version: 3,
    host: "desktop",
    platform: "macos",
    autoCopy: parsed.value.autoCopy,
    ...(parsed.value.optionMode ? { optionMode: parsed.value.optionMode } : {}),
    ...(parsed.value.doubleCommand !== undefined && {
      doubleCommand: parsed.value.doubleCommand,
    }),
    bindings: knownOverrides,
  };
  const resolved = resolveDesktopBindings(preferences);
  const conflictActions = [...resolved.issues.keys()];
  return {
    status: "ready",
    preferences,
    unknownActions,
    conflictActions,
  };
}
