import { formatTriggerKindLabel } from "@sigo/routines/headless";
import { X } from "lucide-react";

import { Button, cn } from "../../ui/index.ts";
import { BOT_SETTINGS_INPUT_CLASS } from "../bots/bot-settings-section.tsx";
import type { RoutineFormState } from "./routine-form.ts";
import {
  ConditionFields,
  Field,
  FieldGroup,
  ScheduleFields,
  WebhookFields,
  type SetForm,
} from "./routine-trigger-fields.tsx";

/** Create or edit form of one Routine (`DeskBotChat` `panel=settings`, decision 0137). */
export function RoutineEditorForm({
  botName,
  computer,
  form,
  setForm,
  cronError,
  createPending,
  updatePending,
  onSubmit,
  onDelete,
}: {
  readonly botName: string;
  readonly computer: string;
  readonly form: RoutineFormState;
  readonly setForm: (next: RoutineFormState | null) => void;
  readonly cronError: string | undefined;
  readonly createPending: boolean;
  readonly updatePending: boolean;
  readonly onSubmit: () => void;
  /** Asks to delete the routine being edited; shown only in edit mode. */
  readonly onDelete: () => void;
}) {
  const set: SetForm = (patch) => setForm({ ...form, ...patch });
  return (
    <div data-slot="routine-editor-form" className={"flex flex-col gap-3 px-2 pt-1 pb-3"}>
      <div className="-my-0.5 -mr-1 flex items-center justify-between">
        <span className="text-body font-semibold text-fg">
          {form.mode === "create" ? "New routine" : "Edit routine"}
        </span>
        <button
          type="button"
          aria-label="Close routine form"
          onClick={() => setForm(null)}
          className="grid size-6 cursor-pointer place-items-center rounded-capsule border-0 bg-transparent text-fg-subtle hover:bg-fill-hover hover:text-fg"
        >
          <X aria-hidden="true" className="size-3.5" />
        </button>
      </div>

      <Field label="Name">
        <input
          type="text"
          value={form.name}
          onChange={(event) => set({ name: event.target.value })}
          placeholder="Morning triage"
          data-slot="routine-name-input"
          className={BOT_SETTINGS_INPUT_CLASS}
        />
      </Field>

      <FieldGroup label="Trigger">
        <div
          role="radiogroup"
          aria-label="Trigger type"
          className="grid grid-cols-3 gap-1 rounded-capsule bg-fill-segment p-0.5"
        >
          {(["schedule", "condition", "webhook"] as const).map((kind) => {
            const active = form.triggerKind === kind;
            return (
              <button
                key={kind}
                type="button"
                role="radio"
                aria-checked={active}
                data-slot="routine-trigger-kind-option"
                data-trigger-kind={kind}
                onClick={() => set({ triggerKind: kind })}
                className={cn(
                  "h-6.5 cursor-pointer rounded-capsule border-0 text-label transition-colors outline-none focus-visible:ring-2 focus-visible:ring-line-focus",
                  active
                    ? "bg-fill-segment-on font-semibold text-fg"
                    : "bg-transparent font-normal text-fg-muted hover:text-fg",
                )}
              >
                {formatTriggerKindLabel(kind)}
              </button>
            );
          })}
        </div>
      </FieldGroup>

      {form.triggerKind === "schedule" && (
        <ScheduleFields cronError={cronError} form={form} set={set} />
      )}
      {form.triggerKind === "condition" && <ConditionFields form={form} set={set} />}
      {form.triggerKind === "webhook" && (
        <WebhookFields botName={botName} computer={computer} form={form} set={set} />
      )}

      <Field label="Instructions">
        <textarea
          value={form.instructions}
          onChange={(event) => set({ instructions: event.target.value })}
          placeholder="What should the Bot do when this runs?"
          rows={3}
          data-slot="routine-instructions-input"
          className={cn(BOT_SETTINGS_INPUT_CLASS, "h-auto resize-none py-2")}
        />
      </Field>

      <FieldGroup label="Notifications">
        <div className="flex items-center gap-1.5 text-body text-fg-muted">
          At most every
          <input
            type="number"
            min={0}
            aria-label="Minutes between notifications"
            value={form.cooldownMinutes}
            onChange={(event) => set({ cooldownMinutes: event.target.value })}
            data-slot="routine-cooldown-input"
            className={cn(BOT_SETTINGS_INPUT_CLASS, "w-16 flex-none")}
          />
          min
        </div>
      </FieldGroup>

      <div className="flex items-center gap-1.5">
        {form.mode === "edit" && (
          <Button
            type="button"
            size="small"
            variant="ghost"
            data-slot="routine-form-delete-button"
            onClick={onDelete}
            className="-ml-2.5 text-danger hover:text-danger"
          >
            Delete
          </Button>
        )}
        <span className="flex-1" />
        <Button type="button" size="small" variant="ghost" onClick={() => setForm(null)}>
          Cancel
        </Button>
        <Button
          type="button"
          size="small"
          variant="primary"
          disabled={createPending || updatePending}
          data-slot="routine-save-button"
          onClick={onSubmit}
        >
          {form.mode === "create" ? "Create routine" : "Save changes"}
        </Button>
      </div>
    </div>
  );
}
