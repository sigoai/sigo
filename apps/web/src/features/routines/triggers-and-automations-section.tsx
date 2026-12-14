import type { RoutineSummary } from "@sigo/routines/contract";
import { Check, Copy, X } from "lucide-react";
import { useState } from "react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  cn,
  INSET_GROUP_CLASS,
  INSET_GROUP_DIVIDER_CLASS,
  Switch,
  toast,
} from "../../ui/index.ts";
import {
  BOT_SETTINGS_ROW_CLASS,
  BOT_SETTINGS_TEXT_ACTION_CLASS,
  BotSettingsRowText,
  BotSettingsSection,
} from "../bots/bot-settings-section.tsx";
import { RoutineEditorForm } from "./routine-editor.tsx";
import {
  buildTriggerFromForm,
  defaultFormState,
  formStateFromRoutine,
  type RoutineFormState,
} from "./routine-form.ts";
import { RoutineList } from "./routine-list.tsx";
import { useBotRoutines } from "./routines-api.ts";

/**
 * `Triggers and automations` section inside Bot settings (`BotHomePanel`, Decision 0051).
 * Manages `Schedule`, deterministic hysteresis `Condition`, and sealed `Webhook` Routines,
 * displays one-time Webhook URLs strictly once on creation, and exposes per-Bot push muting.
 */
export function TriggersAndAutomationsSection({
  environmentId,
  botId,
  botName,
}: {
  readonly environmentId: string;
  readonly botId: string;
  readonly botName: string;
}) {
  const { data, isLoading, create, update, toggle, remove, setMuted } = useBotRoutines(
    environmentId,
    botId,
  );
  const [form, setForm] = useState<RoutineFormState | null>(null);
  const [oneTimeUrl, setOneTimeUrl] = useState<{
    readonly routineName: string;
    readonly url: string;
  } | null>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<RoutineSummary | null>(null);

  const description = `Wake ${botName} on a schedule, condition, or webhook.`;
  if (isLoading || !data) {
    return (
      <BotSettingsSection label="Triggers and automations" description={description}>
        <div className={cn(INSET_GROUP_CLASS, BOT_SETTINGS_ROW_CLASS, "text-fg-subtle")}>
          Loading routines…
        </div>
      </BotSettingsSection>
    );
  }

  const routines = data.routines;
  const muted = data.notificationsMuted;

  function handleSubmit() {
    if (!form) return;
    const name = form.name.trim();
    const instructions = form.instructions.trim();
    if (!name || !instructions) {
      toast.error("Name and instructions are required.");
      return;
    }
    const trigger = buildTriggerFromForm(form);
    if (!trigger) {
      toast.error("Check the trigger configuration and try again.");
      return;
    }
    const cooldownMins = Number(form.cooldownMinutes);
    const cooldownMs =
      Number.isFinite(cooldownMins) && cooldownMins >= 0 ? Math.round(cooldownMins * 60_000) : 0;

    if (form.mode === "create") {
      create.mutate(
        {
          name,
          instructions,
          trigger,
          modelSlot: form.modelSlot,
          cooldownMs,
        },
        {
          onSuccess(res) {
            setForm(null);
            if (res.oneTimeWebhookUrl) {
              setOneTimeUrl({ routineName: res.routine.name, url: res.oneTimeWebhookUrl });
              setCopiedUrl(false);
            }
            toast.success(`Created routine "${res.routine.name}".`);
          },
          onError() {
            toast.error("Could not create routine. Check schedule syntax and fields.");
          },
        },
      );
      return;
    }

    if (!form.editingId) return;
    update.mutate(
      {
        routineId: form.editingId,
        ...(form.editingVersion !== undefined && { expectedVersion: form.editingVersion }),
        name,
        instructions,
        trigger,
        modelSlot: form.modelSlot,
        cooldownMs,
      },
      {
        onSuccess(res) {
          setForm(null);
          if (res.oneTimeWebhookUrl) {
            setOneTimeUrl({ routineName: res.routine.name, url: res.oneTimeWebhookUrl });
            setCopiedUrl(false);
          }
          toast.success(`Updated routine "${res.routine.name}".`);
        },
        onError() {
          toast.error("Could not update routine (it may have changed concurrently).");
        },
      },
    );
  }

  function confirmDelete(routine: RoutineSummary) {
    setPendingDelete(null);
    remove.mutate(
      { routineId: routine.id, expectedVersion: routine.version },
      {
        onSuccess() {
          if (form?.editingId === routine.id) setForm(null);
          toast.success(`Deleted routine "${routine.name}".`);
        },
      },
    );
  }

  function handleCopyOneTimeUrl() {
    if (!oneTimeUrl) return;
    void navigator.clipboard?.writeText(oneTimeUrl.url).then(
      () => {
        setCopiedUrl(true);
        toast.success("Copied webhook URL to clipboard.");
      },
      () => {
        toast.error("Could not copy URL automatically; select and copy it manually.");
      },
    );
  }

  const addRoutineButton = (
    <button
      type="button"
      data-slot="routine-add-button"
      aria-expanded={form?.mode === "create"}
      onClick={() => setForm(form ? null : defaultFormState())}
      className={BOT_SETTINGS_TEXT_ACTION_CLASS}
    >
      Add routine
    </button>
  );

  return (
    <BotSettingsSection
      label="Triggers and automations"
      data-slot="bot-triggers-and-automations"
      description={description}
      action={routines.length > 0 ? addRoutineButton : undefined}
    >
      {/* One-time Webhook URL reveal banner (never shown again after dismissal or reload) */}
      {oneTimeUrl && (
        <div
          data-slot="routine-one-time-webhook-url"
          className="flex flex-col gap-2 rounded-card bg-status-attention-dim p-3 ring-1 ring-status-attention-ring"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-label font-semibold text-status-attention">
              Copy webhook URL for {oneTimeUrl.routineName}
            </span>
            <button
              type="button"
              aria-label="Dismiss webhook URL"
              data-slot="routine-one-time-url-dismiss"
              onClick={() => setOneTimeUrl(null)}
              className="grid size-6 cursor-pointer place-items-center rounded-capsule border-0 bg-transparent text-fg-muted hover:bg-fill-hover hover:text-fg"
            >
              <X aria-hidden="true" className="size-3.5" />
            </button>
          </div>
          <span className="text-caption text-fg-muted">
            Shown once only. Sigo stores only a hash of this token — copy it now before dismissing.
          </span>
          <code
            data-slot="routine-one-time-url-value"
            className="rounded-inner bg-surface-card px-2.5 py-1.5 font-mono text-caption break-all text-fg ring-1 ring-line-hair"
          >
            {oneTimeUrl.url}
          </code>
          <div className="flex items-center justify-end gap-1.5">
            <Button
              type="button"
              size="small"
              variant="secondary"
              data-slot="routine-one-time-url-copy"
              onClick={handleCopyOneTimeUrl}
            >
              {copiedUrl ? (
                <Check aria-hidden="true" className="size-3.5 text-status-done" />
              ) : (
                <Copy aria-hidden="true" className="size-3.5" />
              )}
              <span>{copiedUrl ? "Copied" : "Copy URL"}</span>
            </Button>
            <Button
              type="button"
              size="small"
              variant="primary"
              onClick={() => setOneTimeUrl(null)}
            >
              Done
            </Button>
          </div>
        </div>
      )}

      {form && (
        <RoutineEditorForm
          form={form}
          setForm={setForm}
          createPending={create.isPending}
          updatePending={update.isPending}
          onSubmit={handleSubmit}
          onDelete={() => {
            const editing = routines.find((routine) => routine.id === form.editingId);
            if (editing) setPendingDelete(editing);
          }}
        />
      )}

      <div className={INSET_GROUP_CLASS}>
        <RoutineList
          routines={routines}
          emptyAction={addRoutineButton}
          togglePending={toggle.isPending}
          removePending={remove.isPending}
          onToggle={(routine, enabled) =>
            toggle.mutate({
              routineId: routine.id,
              enabled,
              expectedVersion: routine.version,
            })
          }
          onEdit={(routine) => setForm(formStateFromRoutine(routine))}
          onDelete={setPendingDelete}
        />
        {/* Per-Bot push notification mute (suppresses alerts without suppressing conversation runs) */}
        <div className={cn(BOT_SETTINGS_ROW_CLASS, INSET_GROUP_DIVIDER_CLASS)}>
          <BotSettingsRowText
            title="Mute routine notifications"
            sub="Results still appear in the conversation"
          />
          <Switch
            aria-label="Mute routine notifications"
            data-slot="routine-bot-mute-switch"
            size="md"
            checked={muted}
            disabled={setMuted.isPending}
            onCheckedChange={(next) => setMuted.mutate(next)}
          />
        </div>
      </div>

      <AlertDialog
        open={pendingDelete !== null}
        onOpenChange={(open) => {
          if (!open) setPendingDelete(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete &ldquo;{pendingDelete?.name}&rdquo;?</AlertDialogTitle>
            <AlertDialogDescription>
              The Bot stops running it. This can&rsquo;t be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              data-slot="routine-delete-confirm"
              onClick={() => {
                if (pendingDelete) confirmDelete(pendingDelete);
              }}
            >
              Delete routine
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </BotSettingsSection>
  );
}
