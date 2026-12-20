import {
  captureShortcutTrigger,
  shortcutBindingScopes,
  type BindingScope,
  type ShortcutId,
  type ShortcutObservation,
  type ShortcutOverride,
  type ShortcutTrigger,
} from "@sigo/keymap";
import { useId, useRef, useState, type KeyboardEvent } from "react";

import { isKeyboardLayoutPending } from "../keyboard/keyboard-layout.ts";
import { shortcutCommandTitle } from "../keyboard/shortcut-commands.ts";
import {
  bindingIssueLabel,
  sameShortcutEnvironment,
  type ShortcutConfiguration,
} from "../keyboard/shortcut-configuration.ts";
import { isComposingKey, readShortcutConfiguration } from "../keyboard/shortcuts.ts";
import {
  inspectShortcutEdit,
  inspectShortcutOverrides,
  replaceOverrides,
} from "./shortcut-edit-plan.ts";
import { saveShortcutOverrides } from "./terminal-keyboard-preferences.ts";

type Draft = {
  use: "primary" | "alias";
  mode: "character" | "physical";
  scope: BindingScope;
  recording: boolean;
  trigger: ShortcutTrigger | undefined;
  observation?: ShortcutObservation | undefined;
  confirmProgram: boolean;
  confirmConflict?:
    | {
        overrides: readonly ShortcutOverride[];
        actions: string;
      }
    | undefined;
  terminal?: boolean | undefined;
  /** Helper line under the recorder. */
  message?: string | undefined;
  /** Save failure; replaces the helper in `danger`. */
  error?: string | undefined;
};

const saveError = {
  changed: "Keyboard settings were changed elsewhere. Check the current bindings and try again.",
  invalid:
    "Saved keyboard settings are corrupted or use an unsupported version and cannot be saved.",
  "preview-changed": "Editing state changed. Reopen the editor and verify the combination.",
  unavailable: "Could not write local settings. Confirm storage is available and try again.",
  uncoordinated:
    "The current host cannot coordinate saves across multiple windows. Current settings were kept.",
};

export function useShortcutBindingEditor({
  action,
  scopes,
  configuration,
  onDone,
}: {
  readonly action: ShortcutId;
  readonly scopes: readonly BindingScope[];
  readonly configuration: ShortcutConfiguration;
  readonly onDone: (message?: string, restoreFocus?: boolean) => void;
}) {
  const existing = configuration.overrides.find((entry) => entry.action === action);
  const [draft, setDraft] = useState<Draft>({
    use: "primary",
    mode:
      existing?.kind === "bind" && existing.trigger.kind === "physical" ? "physical" : "character",
    scope: existing?.scope ?? scopes[0] ?? "terminal",
    // The editor opens from a click on the row's key, which asks to record a new one (decision 0165).
    recording: true,
    trigger: undefined,
    confirmProgram: false,
  });
  const [saving, setSaving] = useState(false);
  const editorRoot = useRef<HTMLElement>(null);
  const recorderId = useId();
  const modeLabelId = useId();
  const scopeId = useId();
  const useIdForRecording = useId();
  const { apple } = configuration.environment;
  const canAddAlias =
    existing?.kind === "bind"
      ? (existing.aliases?.length ?? 0) < 4
      : configuration.effective.bindings.some(
          (binding) => binding.action === action && binding.origin === "default",
        );
  const addingAlias = draft.use === "alias" && canAddAlias;
  const sameUserScope = addingAlias && existing?.kind === "bind";
  const scope = draft.terminal ? "terminal" : sameUserScope ? existing.scope : draft.scope;
  const binding: Extract<ShortcutOverride, { kind: "bind" }> | undefined =
    draft.trigger &&
    (addingAlias && existing?.kind === "bind"
      ? {
          ...existing,
          aliases: [...(existing.aliases ?? []), draft.trigger],
          allowProgramInput: draft.confirmProgram,
        }
      : {
          action,
          scope,
          kind: "bind",
          trigger: draft.trigger,
          allowProgramInput: draft.confirmProgram,
          ...(addingAlias && { keepDefault: true }),
        });
  const entries = configuration.overrides;
  function terminalOverride(): Extract<ShortcutOverride, { kind: "terminal" }> {
    const triggers =
      existing?.kind === "bind"
        ? [existing.trigger, ...(existing.aliases ?? [])]
        : existing?.kind === "terminal"
          ? existing.triggers
          : configuration.effective.bindings
              .filter((entry) => entry.action === action)
              .map(({ trigger }) => trigger);
    return { action, scope: "terminal", kind: "terminal", triggers };
  }
  const terminal = draft.terminal ? terminalOverride() : undefined;
  const proposal = terminal ?? binding;
  const unconfirmed =
    binding && !draft.terminal
      ? inspectShortcutEdit(
          configuration,
          action,
          [{ ...binding, allowProgramInput: false }],
          draft.observation,
        )
      : undefined;
  const programConfirmation = unconfirmed?.issue === "confirm-program-input";
  const preview = terminal
    ? inspectShortcutEdit(configuration, action, [terminal], draft.observation)
    : binding && programConfirmation
      ? inspectShortcutEdit(
          configuration,
          action,
          [{ ...binding, allowProgramInput: true }],
          draft.observation,
        )
      : unconfirmed;
  const message = programConfirmation
    ? bindingIssueLabel["confirm-program-input"]
    : preview?.issue
      ? bindingIssueLabel[preview.issue]
      : undefined;
  const conflicts = preview?.conflicts ?? [];
  const duplicate = preview?.duplicate ?? false;
  const conflictActions = conflicts.join(",");
  const confirmed =
    draft.confirmConflict?.overrides === entries &&
    draft.confirmConflict.actions === conflictActions;
  const canSave =
    proposal &&
    (!programConfirmation || draft.confirmProgram) &&
    !duplicate &&
    !preview?.issue &&
    (conflicts.length === 0 || confirmed);

  function resetDraft(change: Partial<Draft>) {
    setDraft((current) => ({
      ...current,
      confirmProgram: false,
      confirmConflict: undefined,
      terminal: undefined,
      message: undefined,
      error: undefined,
      ...(Object.hasOwn(change, "trigger") && { observation: undefined }),
      ...change,
    }));
  }

  function recordKey(event: KeyboardEvent<HTMLButtonElement>) {
    if (!draft.recording || event.repeat || event.key === "Tab") return;
    if (isComposingKey(event.nativeEvent) || event.getModifierState("AltGraph")) return;
    if (
      event.key === "Escape" &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.metaKey &&
      !event.shiftKey
    ) {
      event.preventDefault();
      event.stopPropagation();
      resetDraft({ recording: false, message: "Recording canceled" });
      return;
    }
    if (!event.nativeEvent.isTrusted || !event.cancelable) return;
    const trigger = captureShortcutTrigger(draft.mode, event.nativeEvent);
    if (!trigger) return;
    event.preventDefault();
    event.stopPropagation();
    const { key, code, metaKey, ctrlKey, altKey, shiftKey } = event;
    resetDraft({
      trigger,
      recording: false,
      observation: {
        action,
        layout: configuration.environment.layout,
        press: { key, code, metaKey, ctrlKey, altKey, shiftKey },
      },
    });
  }

  async function save(
    next: ShortcutOverride[],
    message: string,
    observation?: ShortcutObservation,
  ) {
    if (saving) return;
    const checked = inspectShortcutOverrides(configuration, action, next, observation);
    const issue =
      checked.issue ?? (checked.duplicate || checked.conflicts.length ? "conflict" : undefined);
    if (issue) {
      const feedback = checked.conflicts.length
        ? `Conflicts with ${checked.conflicts.map((id) => `"${shortcutCommandTitle(id)}"`).join(", ")}. Current settings were kept.`
        : bindingIssueLabel[issue];
      setDraft((current) => ({ ...current, error: feedback }));
      return;
    }
    setSaving(true);
    const result = await saveShortcutOverrides(
      configuration.environment.host,
      entries,
      checked.updated,
      () =>
        editorRoot.current?.isConnected === true &&
        !isKeyboardLayoutPending() &&
        sameShortcutEnvironment(configuration.environment, readShortcutConfiguration().environment),
    );
    if (!editorRoot.current?.isConnected) return;
    setSaving(false);
    if (result === "saved") onDone(message, editorRoot.current.contains(document.activeElement));
    else setDraft((current) => ({ ...current, error: saveError[result] }));
  }

  function saveBinding() {
    if (!proposal || !canSave) return;
    const displaced: ShortcutOverride[] = conflicts.map((id) => ({
      action: id,
      kind: "unbound",
      scope:
        entries.find((entry) => entry.action === id)?.scope ??
        shortcutBindingScopes(id, configuration.environment)[0] ??
        draft.scope,
    }));
    void save(
      replaceOverrides(entries, [proposal, ...displaced]),
      proposal.kind === "terminal" ? "Passed combination to terminal." : "Binding saved.",
      draft.observation,
    );
  }

  function clear(kind: "unbound" | "disabled" | "terminal") {
    if (saving) return;
    const fields = { action, scope: draft.scope };
    if (kind === "terminal") {
      const terminalBinding = terminalOverride();
      const plan = inspectShortcutEdit(configuration, action, [terminalBinding]);
      if (plan.conflicts.length > 0) {
        resetDraft({ terminal: true, trigger: undefined, recording: false });
      } else {
        void save(
          replaceOverrides(entries, [terminalBinding]),
          "Passed combination to terminal.",
          draft.observation,
        );
      }
      return;
    }
    void save(
      replaceOverrides(entries, [{ ...fields, kind }]),
      kind === "unbound" ? "Binding removed." : "Shortcut disabled.",
      draft.observation,
    );
  }
  return {
    draft,
    setDraft,
    saving,
    editorRoot,
    recorderId,
    modeLabelId,
    scopeId,
    useIdForRecording,
    scope,
    canAddAlias,
    sameUserScope,
    resetDraft,
    recordKey,
    save,
    clear,
    saveBinding,
    message,
    programConfirmation,
    duplicate,
    conflicts,
    conflictActions,
    confirmed,
    entries,
    existing,
    canSave,
    apple,
  };
}
