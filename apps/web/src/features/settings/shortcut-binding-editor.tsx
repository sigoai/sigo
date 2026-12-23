import type { BindingScope, ShortcutId } from "@sigo/keymap";
import { shortcutTriggerLabel } from "@sigo/keymap";
import { ChevronDown } from "lucide-react";

import {
  Button,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Kbd,
  NativeSelect,
  NativeSelectOption,
  SegmentedToggleGroup,
  SegmentedToggleGroupItem,
} from "../../ui/index.ts";
import { shortcutCommandTitle } from "../keyboard/shortcut-commands.ts";
import { type ShortcutConfiguration } from "../keyboard/shortcut-configuration.ts";
import {
  SETTINGS_FIELD_LABEL_CLASS,
  SETTINGS_FIELD_WELL_CLASS,
  SettingsField,
  settingsFieldHelpId,
} from "./settings-field.tsx";
import { useShortcutBindingEditor } from "./use-shortcut-binding-editor.ts";

// DeskKeyboardSettings binding editor (decisions 0143 and 0165): Recording use, Recording mode and Scope; the Combination
// field whose helper is the recorder's status or error; then "Other options", Cancel and the one primary Save.
// It opens from a click on the row's key, so the recorder starts focused and waiting for a combination.

/** A recorded key inside a row or the recorder (DeskKeyboardSettings `.keys kbd`). */
export const SHORTCUT_KEY_CLASS = "bg-fill-strong px-1.75 font-normal text-fg";

const CALLOUT_CLASS =
  "flex flex-col gap-2 rounded-card bg-fill-faint px-3 py-2.5 text-label text-fg-muted";
const CALLOUT_CHECK_CLASS = "flex items-center gap-2 text-body text-fg";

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
  // Destructured so the React Compiler sees `editorRoot` as the only ref.
  const {
    draft,
    setDraft,
    saving,
    editorRoot,
    recorderId,
    modeLabelId,
    scopeId,
    useIdForRecording,
    scope: currentScope,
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
  const help = editorHelp({ draft, saving, duplicate, programConfirmation, message, conflicts });
  const recorded = draft.trigger && shortcutTriggerLabel(draft.trigger, apple);
  const recorderText =
    recorded || (draft.recording ? "Waiting for a combination…" : "Record combination");

  return (
    <section
      ref={editorRoot}
      aria-label={`Edit the ${label} shortcut`}
      aria-busy={saving}
      className="flex flex-col gap-3.5 rounded-card bg-surface-card p-3.5 shadow-rest"
    >
      <div className="flex flex-wrap gap-x-4 gap-y-3">
        {canAddAlias && (
          <SettingsField
            label="Recording use"
            htmlFor={useIdForRecording}
            className="flex-1 basis-37.5"
          >
            <NativeSelect
              id={useIdForRecording}
              className="h-7.5"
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
          </SettingsField>
        )}
        <div className="flex min-w-0 flex-1 basis-37.5 flex-col gap-1.5">
          <span id={modeLabelId} className={SETTINGS_FIELD_LABEL_CLASS}>
            Recording mode
          </span>
          <SegmentedToggleGroup
            type="single"
            segmentSize="sm"
            aria-labelledby={modeLabelId}
            className="w-full"
            value={draft.mode}
            onValueChange={(mode) => {
              if (mode === "character" || mode === "physical")
                resetDraft({ mode, trigger: undefined, recording: false });
            }}
          >
            <SegmentedToggleGroupItem value="character" className="flex-1">
              Character
            </SegmentedToggleGroupItem>
            <SegmentedToggleGroupItem value="physical" className="flex-1">
              Physical position
            </SegmentedToggleGroupItem>
          </SegmentedToggleGroup>
        </div>
        <SettingsField label="Scope" htmlFor={scopeId} className="flex-1 basis-37.5">
          <NativeSelect
            id={scopeId}
            className="h-7.5"
            value={currentScope}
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
        </SettingsField>
      </div>
      <SettingsField
        label="Combination"
        htmlFor={recorderId}
        {...(help.error
          ? { error: <span role="status">{help.text}</span> }
          : { helper: <span role="status">{help.text}</span> })}
      >
        <button
          type="button"
          id={recorderId}
          // The name keeps the visible text (WCAG 2.5.3), so speech input can say what it sees.
          aria-label={
            recorderText === "Record combination"
              ? recorderText
              : `Record combination: ${recorderText}`
          }
          aria-describedby={settingsFieldHelpId(recorderId)}
          aria-pressed={draft.recording}
          aria-invalid={help.error || undefined}
          // Clicking a key opened this editor to change that key, so recording starts here.
          autoFocus
          data-shortcut-recorder={draft.recording ? "" : undefined}
          className={cn(
            SETTINGS_FIELD_WELL_CLASS,
            "flex w-full cursor-pointer items-center gap-2 px-3 text-left",
            draft.recording && "ring-2 ring-line-focus",
            help.error && "inset-ring-danger focus-visible:ring-danger",
          )}
          onClick={() => resetDraft({ recording: !draft.recording, trigger: undefined })}
          onKeyDown={recordKey}
          onBlur={() =>
            setDraft((current) => (current.recording ? { ...current, recording: false } : current))
          }
        >
          {recorded ? (
            <Kbd className={SHORTCUT_KEY_CLASS}>{recorded}</Kbd>
          ) : (
            <span className="text-fg-subtle">{recorderText}</span>
          )}
        </button>
      </SettingsField>
      {programConfirmation && (
        <div className={CALLOUT_CLASS}>
          {message && <p className="m-0">{message}</p>}
          <label className={CALLOUT_CHECK_CLASS}>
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
      {!duplicate && conflicts.length > 0 && (
        <div className={CALLOUT_CLASS}>
          <p className="m-0">
            This key overlaps with{" "}
            {conflicts.map((id) => `"${shortcutCommandTitle(id)}"`).join(", ")}. After replacing,
            that action has no key.
          </p>
          <label className={CALLOUT_CHECK_CLASS}>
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
      <div className="flex items-center gap-2">
        {/* The alternatives to recording a key share one menu; each can be undone with Reset action to default, so none confirms. */}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="small"
              className="-ml-2.5 text-fg-muted"
              rightIcon={<ChevronDown aria-hidden="true" className="size-3 text-fg-subtle" />}
            >
              Other options
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            {existing && (
              <DropdownMenuItem
                disabled={saving}
                onSelect={() =>
                  void save(
                    entries.filter((entry) => entry.action !== action),
                    "Default binding restored for this action.",
                  )
                }
              >
                Reset action to default
              </DropdownMenuItem>
            )}
            <DropdownMenuItem disabled={saving} onSelect={() => clear("unbound")}>
              Remove binding
            </DropdownMenuItem>
            <DropdownMenuItem disabled={saving} onSelect={() => clear("disabled")}>
              Disable shortcut
            </DropdownMenuItem>
            <DropdownMenuItem disabled={saving} onSelect={() => clear("terminal")}>
              Pass to terminal
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <span className="flex-1" />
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
          variant="primary"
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

/** The recorder's helper line: its status, or an error that replaces it. */
function editorHelp({
  draft,
  saving,
  duplicate,
  programConfirmation,
  message,
  conflicts,
}: Pick<
  ReturnType<typeof useShortcutBindingEditor>,
  "draft" | "saving" | "duplicate" | "programConfirmation" | "message" | "conflicts"
>): { text: string; error?: boolean } {
  if (saving) return { text: "Saving keyboard settings…" };
  if (draft.error) return { text: draft.error, error: true };
  if (draft.message) return { text: draft.message };
  if (draft.recording)
    return { text: "Press a combination. Tab leaves the recorder, Escape cancels" };
  if (duplicate) return { text: "This combination already belongs to this action", error: true };
  if (programConfirmation) return { text: "Confirm overriding program input before saving" };
  if (message) return { text: message, error: true };
  if (conflicts.length > 0) return { text: "Resolve the conflict below before saving" };
  if (draft.trigger)
    return {
      text: `Recorded by ${draft.mode === "character" ? "character" : "physical position"}`,
    };
  return { text: "Select the field, then press a combination" };
}
