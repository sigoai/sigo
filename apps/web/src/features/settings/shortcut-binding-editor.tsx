import {
  captureShortcutTrigger,
  shortcutBindingScopes,
  shortcutTriggerLabel,
  type BindingScope,
  type ShortcutId,
  type ShortcutObservation,
  type ShortcutOverride,
  type ShortcutTrigger,
} from "@sigo/keymap";
import { useId, useRef, useState, type KeyboardEvent } from "react";

import { Button, cn, Kbd, NativeSelect, NativeSelectOption } from "../../ui/index.ts";
import { isKeyboardLayoutPending } from "../workbench/keyboard-layout.ts";
import {
  bindingIssueLabel,
  sameShortcutEnvironment,
  type ShortcutConfiguration,
} from "../workbench/shortcut-configuration.ts";
import { isComposingKey, readShortcutConfiguration } from "../workbench/shortcuts.ts";
import { commandTitle } from "../workbench/workbench-commands.ts";
import {
  inspectShortcutEdit,
  inspectShortcutOverrides,
  replaceOverrides,
} from "./shortcut-edit-plan.ts";
import { saveShortcutOverrides } from "./terminal-keyboard-preferences.ts";
import { isDesktopMacBrowser, webShortcutImpacts } from "./web-shortcut-impact.ts";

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
  message?: string | undefined;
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

export function ShortcutBindingEditor({
  action,
  label,
  scopes,
  configuration,
  onDone,
}: {
  action: ShortcutId;
  label: string;
  scopes: readonly BindingScope[];
  configuration: ShortcutConfiguration;
  onDone: (message?: string, restoreFocus?: boolean) => void;
}) {
  const existing = configuration.overrides.find((entry) => entry.action === action);
  const [draft, setDraft] = useState<Draft>({
    use: "primary",
    mode:
      existing?.kind === "bind" && existing.trigger.kind === "physical" ? "physical" : "character",
    scope: existing?.scope ?? scopes[0] ?? "terminal",
    recording: false,
    trigger: undefined,
    confirmProgram: false,
  });
  const [saving, setSaving] = useState(false);
  const editorRoot = useRef<HTMLElement>(null);
  const helpId = useId();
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
      resetDraft({ recording: false, message: "Recording canceled." });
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
        ? `Conflicts with ${checked.conflicts.map((id) => `"${commandTitle(id)}"`).join(", ")}. Current settings were kept.`
        : bindingIssueLabel[issue];
      setDraft((current) => ({ ...current, message: feedback }));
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
    else setDraft((current) => ({ ...current, message: saveError[result] }));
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

  return (
    <section
      ref={editorRoot}
      aria-label={`Edit the ${label} shortcut`}
      aria-busy={saving}
      className="flex flex-col gap-3 rounded-card bg-surface-card p-4"
    >
      {configuration.environment.host === "web" && (
        <p className="m-0 text-body-sm text-fg-muted">
          In terminal input scope, active bindings may override cancelable browser actions:{" "}
          {webShortcutImpacts(
            configuration.environment,
            isDesktopMacBrowser(
              configuration.environment,
              navigator.platform,
              navigator.maxTouchPoints,
            ),
          ).map(({ chord, browserAction }) => `${chord} may override ${browserAction}; `)}
          Browser behavior is restored when focus leaves the terminal. Tabs, windows, address bar,
          zoom, DevTools, printing, and system-reserved combinations remain managed by the host.
        </p>
      )}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {canAddAlias && (
          <div className="flex flex-col gap-1">
            <label htmlFor={useIdForRecording} className="text-body-sm font-medium">
              Recording use
            </label>
            <NativeSelect
              id={useIdForRecording}
              size="sm"
              value={draft.use}
              onChange={(event) => {
                resetDraft({
                  use: event.target.value === "alias" ? "alias" : "primary",
                  trigger: undefined,
                  recording: false,
                });
              }}
            >
              <NativeSelectOption value="primary">Replace primary binding</NativeSelectOption>
              <NativeSelectOption value="alias">Add alias</NativeSelectOption>
            </NativeSelect>
          </div>
        )}
        <fieldset className="m-0 border-0 p-0">
          <legend className="mb-1 text-body-sm font-medium">Recording mode</legend>
          <div className="flex flex-wrap gap-3 text-body-sm">
            <label className="flex items-center gap-1.5">
              <input
                type="radio"
                name={helpId}
                className="accent-accent"
                checked={draft.mode === "character"}
                onChange={() =>
                  resetDraft({ mode: "character", trigger: undefined, recording: false })
                }
              />
              Character
            </label>
            <label className="flex items-center gap-1.5">
              <input
                type="radio"
                name={helpId}
                className="accent-accent"
                checked={draft.mode === "physical"}
                onChange={() =>
                  resetDraft({ mode: "physical", trigger: undefined, recording: false })
                }
              />
              Physical position
            </label>
          </div>
        </fieldset>
        <div className="flex flex-col gap-1">
          <label htmlFor={scopeId} className="text-body-sm font-medium">
            Scope
          </label>
          <NativeSelect
            id={scopeId}
            size="sm"
            value={scope}
            disabled={sameUserScope || draft.terminal}
            onChange={(event) => {
              resetDraft({
                scope: event.target.value === "workbench" ? "workbench" : "terminal",
              });
            }}
          >
            {scopes.map((scope) => (
              <NativeSelectOption key={scope} value={scope}>
                {scope === "workbench" ? "Workbench" : "Terminal input"}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
      </div>
      <p id={helpId} className="m-0 text-body-sm text-fg-muted">
        Record a combination. Tab moves out of the recorder; Escape cancels recording.
      </p>
      <Button
        type="button"
        variant="secondary"
        aria-describedby={helpId}
        aria-pressed={draft.recording}
        data-shortcut-recorder={draft.recording ? "" : undefined}
        className={cn(
          "min-h-row-comfy w-full rounded-card text-body",
          draft.recording && "outline-2 outline-offset-2 outline-line-focus",
        )}
        onClick={() => resetDraft({ recording: !draft.recording, trigger: undefined })}
        onKeyDown={recordKey}
        onBlur={() =>
          setDraft((current) => (current.recording ? { ...current, recording: false } : current))
        }
      >
        Record combination
      </Button>
      <p role="status" className="m-0 text-body-sm text-fg-muted">
        {saving
          ? "Saving keyboard settings."
          : (draft.message ??
            (draft.recording
              ? "Waiting for a combination in the recorder."
              : draft.trigger && (
                  <>
                    Recorded {draft.mode === "character" ? "character" : "physical position"}{" "}
                    <Kbd variant="capsule">{shortcutTriggerLabel(draft.trigger, apple)}</Kbd>.
                  </>
                )))}
      </p>
      {message && !programConfirmation && (
        <p className="m-0 text-body-sm" role="status">
          {message}
        </p>
      )}
      {programConfirmation && (
        <div className="flex flex-col gap-2 rounded-card bg-fill-regular px-3 py-2.5 text-body-sm">
          {message && (
            <p className="m-0 text-fg-muted" role="status">
              {message}
            </p>
          )}
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              className="accent-accent"
              checked={draft.confirmProgram}
              onChange={(event) => setDraft({ ...draft, confirmProgram: event.target.checked })}
            />
            I confirm overriding program input
          </label>
        </div>
      )}
      {duplicate && (
        <p className="m-0 text-body-sm" role="status">
          This combination overlaps with an existing key on this action.
        </p>
      )}
      {!duplicate && conflicts.length > 0 && (
        <div className="flex flex-col gap-2 rounded-card bg-fill-regular px-3 py-2.5 text-body-sm">
          <p className="m-0 text-fg-muted" role="status">
            This key overlaps with {conflicts.map((id) => `"${commandTitle(id)}"`).join(", ")}.
            After replacing, that action has no key.
          </p>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              className="accent-accent"
              checked={confirmed}
              onChange={(event) =>
                setDraft({
                  ...draft,
                  confirmConflict: event.target.checked
                    ? { overrides: entries, actions: conflictActions }
                    : undefined,
                })
              }
            />
            Unbind the conflicting action
          </label>
        </div>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        {existing && (
          <Button
            type="button"
            variant="secondary"
            size="small"
            aria-disabled={saving}
            onClick={() =>
              void save(
                entries.filter((entry) => entry.action !== action),
                "Default binding restored for this action.",
              )
            }
          >
            Reset action to default
          </Button>
        )}
        <Button
          type="button"
          variant="secondary"
          size="small"
          aria-disabled={saving}
          onClick={() => clear("unbound")}
        >
          Remove binding
        </Button>
        <Button
          type="button"
          variant="secondary"
          size="small"
          aria-disabled={saving}
          onClick={() => clear("disabled")}
        >
          Disable shortcut
        </Button>
        <Button
          type="button"
          variant="secondary"
          size="small"
          aria-disabled={saving}
          onClick={() => clear("terminal")}
        >
          Pass to terminal
        </Button>
        <Button
          type="button"
          variant="secondary"
          size="small"
          disabled={saving}
          onClick={() => onDone()}
        >
          Cancel
        </Button>
        <Button
          type="button"
          variant="accent"
          size="small"
          disabled={!canSave && !saving}
          aria-disabled={saving}
          onClick={saveBinding}
        >
          {draft.terminal ? "Confirm pass to terminal" : "Save binding"}
        </Button>
      </div>
    </section>
  );
}
