import type { BindingScope, ShortcutId } from "@sigo/keymap";
import { shortcutTriggerLabel } from "@sigo/keymap";

import { Kbd, NativeSelect, NativeSelectOption, cn, Button } from "../../ui/index.ts";
import { type ShortcutConfiguration } from "../workbench/shortcut-configuration.ts";
import { commandTitle } from "../workbench/workbench-commands.ts";
import { useShortcutBindingEditor } from "./use-shortcut-binding-editor.ts";
import { isDesktopMacBrowser, webShortcutImpacts } from "./web-shortcut-impact.ts";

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
  const {
    draft,
    setDraft,
    saving,
    editorRoot,
    helpId,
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
  } = useShortcutBindingEditor({ action, scopes, configuration, onDone });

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
