import { BellOff, Check, Copy, Plus, X } from "lucide-react";
import { useState } from "react";

import { Button, cn, toast } from "../../ui/index.ts";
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
}: {
  readonly environmentId: string;
  readonly botId: string;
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

  if (isLoading || !data) {
    return (
      <section aria-label="Triggers and automations" className="flex flex-col gap-1.5">
        <h3 className="m-0 px-1 text-body font-bold text-fg">Triggers and automations</h3>
        <div className="rounded-card bg-fill-regular px-3 py-2.5 text-body-sm text-fg-subtle">
          Loading routines…
        </div>
      </section>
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

  return (
    <section
      aria-label="Triggers and automations"
      data-slot="bot-triggers-and-automations"
      className="flex flex-col gap-2"
    >
      <div className="flex items-center justify-between px-1">
        <h3 className="m-0 text-body font-bold text-fg">Triggers and automations</h3>
        <button
          type="button"
          data-slot="routine-add-button"
          onClick={() => setForm(form ? null : defaultFormState())}
          className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-capsule border-0 bg-fill-regular px-2 text-caption font-medium text-fg hover:bg-fill-hover"
        >
          <Plus aria-hidden="true" className="size-3" />
          <span>Add routine</span>
        </button>
      </div>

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

      {/* Per-Bot push notification mute (suppresses alerts without suppressing conversation runs) */}
      <div className="flex items-center justify-between gap-2 rounded-card bg-fill-regular px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <BellOff aria-hidden="true" className="size-3.5 flex-none text-fg-muted" />
          <div className="flex min-w-0 flex-col">
            <span className="text-body-sm font-medium text-fg">Mute routine notifications</span>
            <span className="text-caption text-fg-subtle">
              Silences push alerts; outputs still appear in conversation
            </span>
          </div>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={muted}
          aria-label="Mute routine notifications"
          data-slot="routine-bot-mute-switch"
          disabled={setMuted.isPending}
          onClick={() => setMuted.mutate(!muted)}
          className={cn(
            "inline-flex h-6 cursor-pointer items-center rounded-capsule border-0 px-2.5 text-caption font-medium ring-1 ring-line-hair transition-colors disabled:opacity-50",
            muted ? "bg-fill-strong text-fg" : "bg-surface-popover text-fg-muted hover:text-fg",
          )}
        >
          {muted ? "Muted" : "On"}
        </button>
      </div>

      {form && (
        <RoutineEditorForm
          form={form}
          setForm={setForm}
          createPending={create.isPending}
          updatePending={update.isPending}
          onSubmit={handleSubmit}
        />
      )}

      <RoutineList
        routines={routines}
        togglePending={toggle.isPending}
        removePending={remove.isPending}
        onToggle={(routine) =>
          toggle.mutate({
            routineId: routine.id,
            enabled: !routine.enabled,
            expectedVersion: routine.version,
          })
        }
        onEdit={(routine) => setForm(formStateFromRoutine(routine))}
        onDelete={(routine) =>
          remove.mutate(
            { routineId: routine.id, expectedVersion: routine.version },
            {
              onSuccess() {
                toast.success(`Deleted routine "${routine.name}".`);
              },
            },
          )
        }
      />
    </section>
  );
}
