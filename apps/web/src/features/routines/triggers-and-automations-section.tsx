import {
  DEFAULT_CONDITION_POLL_INTERVAL_MS,
  DEFAULT_ROUTINE_COOLDOWN_MS,
  formatCooldownLabel,
  formatTriggerSummary,
  type ConditionOperator,
  type RepositoryConditionMetric,
  type RoutineModelSlot,
  type RoutineSummary,
  type RoutineTriggerInput,
  type RoutineTriggerKind,
} from "@sigo/routines/contract";
import {
  formatConditionStateLabel,
  formatModelSlotLabel,
  formatTriggerKindLabel,
} from "@sigo/routines/headless";
import {
  Activity,
  BellOff,
  Check,
  Clock,
  Copy,
  Pencil,
  Plus,
  Trash2,
  Webhook,
  X,
} from "lucide-react";
import { useState } from "react";

import { Button, cn, toast } from "../../ui/index.ts";
import { useBotRoutines } from "./routines-api.ts";

interface RoutineFormState {
  readonly mode: "create" | "edit";
  readonly editingId?: string | undefined;
  readonly editingVersion?: number | undefined;
  readonly name: string;
  readonly instructions: string;
  readonly triggerKind: RoutineTriggerKind;
  readonly scheduleKind: "cron" | "interval";
  readonly cron: string;
  readonly intervalMinutes: string;
  readonly conditionSourceKind: "repository" | "connector";
  readonly repoPath: string;
  readonly repoMetric: RepositoryConditionMetric;
  readonly connectionId: string;
  readonly connectorToolName: string;
  readonly connectorMetric: string;
  readonly operator: ConditionOperator;
  readonly threshold: string;
  readonly rearmThreshold: string;
  readonly pollIntervalSeconds: string;
  readonly hmacHeader: string;
  readonly hmacSecret: string;
  readonly modelSlot: RoutineModelSlot;
  readonly cooldownMinutes: string;
}

function defaultFormState(): RoutineFormState {
  return {
    mode: "create",
    name: "",
    instructions: "",
    triggerKind: "schedule",
    scheduleKind: "cron",
    cron: "0 9 * * 1-5",
    intervalMinutes: "60",
    conditionSourceKind: "repository",
    repoPath: ".",
    repoMetric: "behind_count",
    connectionId: "",
    connectorToolName: "github_list_issues",
    connectorMetric: "open_issues",
    operator: "gte",
    threshold: "5",
    rearmThreshold: "",
    pollIntervalSeconds: String(DEFAULT_CONDITION_POLL_INTERVAL_MS / 1000),
    hmacHeader: "x-hub-signature-256",
    hmacSecret: "",
    modelSlot: "routineCheap",
    cooldownMinutes: String(DEFAULT_ROUTINE_COOLDOWN_MS / 60_000),
  };
}

function formStateFromRoutine(routine: RoutineSummary): RoutineFormState {
  const base = defaultFormState();
  const baseWithCommon: RoutineFormState = {
    ...base,
    mode: "edit",
    editingId: routine.id,
    editingVersion: routine.version,
    name: routine.name,
    instructions: routine.instructions,
    triggerKind: routine.trigger.kind,
    modelSlot: routine.modelSlot,
    cooldownMinutes: String(Math.round(routine.cooldownMs / 60_000)),
  };

  if (routine.trigger.kind === "schedule") {
    return {
      ...baseWithCommon,
      scheduleKind: routine.trigger.scheduleKind,
      cron: routine.trigger.cron ?? base.cron,
      intervalMinutes: String(
        Math.max(1, Math.round((routine.trigger.intervalMs ?? 3_600_000) / 60_000)),
      ),
    };
  }
  if (routine.trigger.kind === "condition") {
    const src = routine.trigger.source;
    return {
      ...baseWithCommon,
      conditionSourceKind: src.sourceKind,
      ...(src.sourceKind === "repository"
        ? { repoPath: src.repoPath, repoMetric: src.metric }
        : {
            connectionId: src.connectionId,
            connectorToolName: src.toolName,
            connectorMetric: src.metric,
          }),
      operator: routine.trigger.operator,
      threshold: routine.trigger.threshold !== undefined ? String(routine.trigger.threshold) : "",
      rearmThreshold:
        routine.trigger.rearmThreshold !== undefined ? String(routine.trigger.rearmThreshold) : "",
      pollIntervalSeconds: String(Math.max(1, Math.round(routine.trigger.pollIntervalMs / 1000))),
    };
  }
  return {
    ...baseWithCommon,
    hmacHeader: routine.trigger.hmacHeader ?? base.hmacHeader,
    hmacSecret: "",
  };
}

function buildTriggerFromForm(form: RoutineFormState): RoutineTriggerInput | null {
  if (form.triggerKind === "schedule") {
    if (form.scheduleKind === "cron") {
      const cron = form.cron.trim();
      if (!cron) return null;
      return { kind: "schedule", scheduleKind: "cron", cron, timezone: "UTC" };
    }
    const mins = Number(form.intervalMinutes);
    if (!Number.isFinite(mins) || mins <= 0) return null;
    return { kind: "schedule", scheduleKind: "interval", intervalMs: Math.round(mins * 60_000) };
  }

  if (form.triggerKind === "condition") {
    const pollSec = Number(form.pollIntervalSeconds);
    const pollIntervalMs =
      Number.isFinite(pollSec) && pollSec >= 1 ? Math.round(pollSec * 1000) : 60_000;
    const parsedThreshold = form.threshold.trim() ? Number(form.threshold) : undefined;
    const parsedRearm = form.rearmThreshold.trim() ? Number(form.rearmThreshold) : undefined;
    if (
      form.operator !== "changed" &&
      (parsedThreshold === undefined || !Number.isFinite(parsedThreshold))
    ) {
      return null;
    }
    if (form.conditionSourceKind === "repository") {
      if (!form.repoPath.trim()) return null;
      return {
        kind: "condition",
        source: {
          sourceKind: "repository",
          repoPath: form.repoPath.trim(),
          metric: form.repoMetric,
        },
        operator: form.operator,
        ...(parsedThreshold !== undefined && { threshold: parsedThreshold }),
        ...(parsedRearm !== undefined &&
          Number.isFinite(parsedRearm) && { rearmThreshold: parsedRearm }),
        pollIntervalMs,
      };
    }
    if (!form.connectionId.trim() || !form.connectorToolName.trim()) return null;
    return {
      kind: "condition",
      source: {
        sourceKind: "connector",
        connectionId: form.connectionId.trim(),
        toolName: form.connectorToolName.trim(),
        args: {},
        metric: form.connectorMetric.trim() || "count",
      },
      operator: form.operator,
      ...(parsedThreshold !== undefined && { threshold: parsedThreshold }),
      ...(parsedRearm !== undefined &&
        Number.isFinite(parsedRearm) && { rearmThreshold: parsedRearm }),
      pollIntervalMs,
    };
  }

  return {
    kind: "webhook",
    ...(form.hmacHeader.trim() && { hmacHeader: form.hmacHeader.trim() }),
    ...(form.hmacSecret.trim() && { hmacSecret: form.hmacSecret.trim() }),
    hmacAlgorithm: "sha256",
  };
}

function TriggerIcon({ kind }: { readonly kind: RoutineTriggerKind }) {
  if (kind === "schedule") return <Clock aria-hidden="true" className="size-3.5 text-fg-muted" />;
  if (kind === "condition")
    return <Activity aria-hidden="true" className="size-3.5 text-fg-muted" />;
  return <Webhook aria-hidden="true" className="size-3.5 text-fg-muted" />;
}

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

      {/* Create / Edit Routine Form */}
      {form && (
        <div
          data-slot="routine-editor-form"
          className="flex flex-col gap-2.5 rounded-card bg-fill-regular p-3 ring-1 ring-line-hair"
        >
          <div className="flex items-center justify-between">
            <span className="text-label font-semibold text-fg">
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

          <input
            type="text"
            value={form.name}
            onChange={(event) => setForm({ ...form, name: event.target.value })}
            aria-label="Routine name"
            placeholder="Routine name (e.g. Morning triage)"
            data-slot="routine-name-input"
            className="h-7.5 rounded-capsule border-0 bg-surface-popover px-3 text-body-sm text-fg ring-1 ring-line-hair outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
          />

          {/* Trigger kind selector */}
          <div
            role="radiogroup"
            aria-label="Trigger type"
            className="grid grid-cols-3 gap-1 rounded-capsule bg-surface-card p-0.5 ring-1 ring-line-hair"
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
                  onClick={() => setForm({ ...form, triggerKind: kind })}
                  className={cn(
                    "h-6.5 cursor-pointer rounded-capsule border-0 text-caption transition-colors",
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

          {form.triggerKind === "schedule" && (
            <div className="flex flex-col gap-1.5">
              <div className="flex gap-1.5">
                <button
                  type="button"
                  data-slot="routine-schedule-mode-cron"
                  onClick={() => setForm({ ...form, scheduleKind: "cron" })}
                  className={cn(
                    "h-6 cursor-pointer rounded-capsule border-0 px-2.5 text-caption",
                    form.scheduleKind === "cron"
                      ? "bg-fill-segment-on font-semibold text-fg"
                      : "bg-surface-card text-fg-muted",
                  )}
                >
                  Cron
                </button>
                <button
                  type="button"
                  data-slot="routine-schedule-mode-interval"
                  onClick={() => setForm({ ...form, scheduleKind: "interval" })}
                  className={cn(
                    "h-6 cursor-pointer rounded-capsule border-0 px-2.5 text-caption",
                    form.scheduleKind === "interval"
                      ? "bg-fill-segment-on font-semibold text-fg"
                      : "bg-surface-card text-fg-muted",
                  )}
                >
                  Interval
                </button>
              </div>
              {form.scheduleKind === "cron" ? (
                <input
                  type="text"
                  value={form.cron}
                  onChange={(event) => setForm({ ...form, cron: event.target.value })}
                  aria-label="Cron expression (UTC)"
                  placeholder="0 9 * * 1-5"
                  data-slot="routine-cron-input"
                  className="h-7 rounded-capsule border-0 bg-surface-popover px-3 font-mono text-caption text-fg ring-1 ring-line-hair outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
                />
              ) : (
                <input
                  type="number"
                  min={1}
                  value={form.intervalMinutes}
                  onChange={(event) => setForm({ ...form, intervalMinutes: event.target.value })}
                  aria-label="Interval minutes"
                  placeholder="Minutes"
                  data-slot="routine-interval-input"
                  className="h-7 rounded-capsule border-0 bg-surface-popover px-3 text-caption text-fg ring-1 ring-line-hair outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
                />
              )}
            </div>
          )}

          {form.triggerKind === "condition" && (
            <div className="flex flex-col gap-1.5">
              <div className="flex gap-1.5">
                <button
                  type="button"
                  data-slot="routine-condition-source-repo"
                  onClick={() => setForm({ ...form, conditionSourceKind: "repository" })}
                  className={cn(
                    "h-6 cursor-pointer rounded-capsule border-0 px-2.5 text-caption",
                    form.conditionSourceKind === "repository"
                      ? "bg-fill-segment-on font-semibold text-fg"
                      : "bg-surface-card text-fg-muted",
                  )}
                >
                  Repository
                </button>
                <button
                  type="button"
                  data-slot="routine-condition-source-connector"
                  onClick={() => setForm({ ...form, conditionSourceKind: "connector" })}
                  className={cn(
                    "h-6 cursor-pointer rounded-capsule border-0 px-2.5 text-caption",
                    form.conditionSourceKind === "connector"
                      ? "bg-fill-segment-on font-semibold text-fg"
                      : "bg-surface-card text-fg-muted",
                  )}
                >
                  Connected service
                </button>
              </div>
              {form.conditionSourceKind === "repository" ? (
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    value={form.repoPath}
                    onChange={(event) => setForm({ ...form, repoPath: event.target.value })}
                    aria-label="Repository path"
                    placeholder="Repository path"
                    data-slot="routine-repo-path-input"
                    className="h-7 min-w-0 flex-1 rounded-capsule border-0 bg-surface-popover px-2.5 font-mono text-caption text-fg ring-1 ring-line-hair"
                  />
                  <select
                    aria-label="Repository metric"
                    value={form.repoMetric}
                    onChange={(event) =>
                      setForm({
                        ...form,
                        repoMetric: event.target.value as RepositoryConditionMetric,
                      })
                    }
                    className="h-7 rounded-capsule border-0 bg-surface-popover px-2 text-caption text-fg ring-1 ring-line-hair"
                  >
                    <option value="behind_count">Behind count</option>
                    <option value="dirty_files">Dirty files</option>
                    <option value="branch_changed">Branch changed</option>
                    <option value="ci_failed">CI failed</option>
                    <option value="open_prs">Open PRs</option>
                  </select>
                </div>
              ) : (
                <div className="flex flex-col gap-1.5">
                  <input
                    type="text"
                    value={form.connectionId}
                    onChange={(event) => setForm({ ...form, connectionId: event.target.value })}
                    aria-label="Connection ID"
                    placeholder="Connection ID"
                    data-slot="routine-connection-id-input"
                    className="h-7 rounded-capsule border-0 bg-surface-popover px-2.5 font-mono text-caption text-fg ring-1 ring-line-hair"
                  />
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      value={form.connectorToolName}
                      onChange={(event) =>
                        setForm({ ...form, connectorToolName: event.target.value })
                      }
                      aria-label="View-only connector tool"
                      placeholder="github_list_issues"
                      className="h-7 min-w-0 flex-1 rounded-capsule border-0 bg-surface-popover px-2.5 font-mono text-caption text-fg ring-1 ring-line-hair"
                    />
                    <input
                      type="text"
                      value={form.connectorMetric}
                      onChange={(event) =>
                        setForm({ ...form, connectorMetric: event.target.value })
                      }
                      aria-label="Metric name"
                      placeholder="open_issues"
                      className="h-7 w-28 rounded-capsule border-0 bg-surface-popover px-2.5 text-caption text-fg ring-1 ring-line-hair"
                    />
                  </div>
                </div>
              )}
              <div className="flex gap-1.5">
                <select
                  aria-label="Condition operator"
                  value={form.operator}
                  onChange={(event) =>
                    setForm({ ...form, operator: event.target.value as ConditionOperator })
                  }
                  className="h-7 rounded-capsule border-0 bg-surface-popover px-2 text-caption text-fg ring-1 ring-line-hair"
                >
                  <option value="gte">&gt;=</option>
                  <option value="gt">&gt;</option>
                  <option value="lte">&lt;=</option>
                  <option value="lt">&lt;</option>
                  <option value="increased">Increased by</option>
                  <option value="changed">Changed</option>
                </select>
                {form.operator !== "changed" && (
                  <>
                    <input
                      type="number"
                      value={form.threshold}
                      onChange={(event) => setForm({ ...form, threshold: event.target.value })}
                      aria-label="Threshold"
                      placeholder="Threshold"
                      data-slot="routine-threshold-input"
                      className="h-7 w-20 rounded-capsule border-0 bg-surface-popover px-2.5 text-caption text-fg ring-1 ring-line-hair"
                    />
                    <input
                      type="number"
                      value={form.rearmThreshold}
                      onChange={(event) => setForm({ ...form, rearmThreshold: event.target.value })}
                      aria-label="Re-arm threshold (optional hysteresis)"
                      placeholder="Re-arm (auto)"
                      data-slot="routine-rearm-input"
                      className="h-7 min-w-0 flex-1 rounded-capsule border-0 bg-surface-popover px-2.5 text-caption text-fg ring-1 ring-line-hair"
                    />
                  </>
                )}
              </div>
              <span className="text-caption text-fg-subtle">
                Checked deterministically without calling a model. Captures an initial Armed
                baseline without firing on creation or wake.
              </span>
            </div>
          )}

          {form.triggerKind === "webhook" && (
            <div className="flex flex-col gap-1.5">
              <span className="text-caption text-fg-subtle">
                Generates a sealed X25519 URL shown once on creation. Incoming payloads are marked
                as untrusted external content.
              </span>
              <input
                type="text"
                value={form.hmacHeader}
                onChange={(event) => setForm({ ...form, hmacHeader: event.target.value })}
                aria-label="HMAC signature header (optional)"
                placeholder="HMAC header (e.g. x-hub-signature-256)"
                data-slot="routine-hmac-header-input"
                className="h-7 rounded-capsule border-0 bg-surface-popover px-2.5 font-mono text-caption text-fg ring-1 ring-line-hair"
              />
              <input
                type="password"
                value={form.hmacSecret}
                onChange={(event) => setForm({ ...form, hmacSecret: event.target.value })}
                aria-label="HMAC signing secret (optional)"
                placeholder="Optional HMAC secret (stored encrypted locally)"
                data-slot="routine-hmac-secret-input"
                className="h-7 rounded-capsule border-0 bg-surface-popover px-2.5 text-caption text-fg ring-1 ring-line-hair"
              />
            </div>
          )}

          <textarea
            value={form.instructions}
            onChange={(event) => setForm({ ...form, instructions: event.target.value })}
            aria-label="Routine instructions"
            placeholder="Instructions for the Bot when this trigger fires…"
            rows={3}
            data-slot="routine-instructions-input"
            className="resize-none rounded-inner border-0 bg-surface-popover p-2.5 text-body-sm text-fg ring-1 ring-line-hair outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
          />

          <div className="flex items-center gap-2">
            <select
              aria-label="Model slot"
              value={form.modelSlot}
              onChange={(event) =>
                setForm({ ...form, modelSlot: event.target.value as RoutineModelSlot })
              }
              data-slot="routine-model-slot-select"
              className="h-7 flex-1 rounded-capsule border-0 bg-surface-popover px-2.5 text-caption text-fg ring-1 ring-line-hair"
            >
              <option value="routineCheap">Fast routine model</option>
              <option value="brain">Main brain model</option>
            </select>
            <input
              type="number"
              min={0}
              value={form.cooldownMinutes}
              onChange={(event) => setForm({ ...form, cooldownMinutes: event.target.value })}
              aria-label="Push cooldown in minutes"
              placeholder="Cooldown (min)"
              data-slot="routine-cooldown-input"
              className="h-7 w-24 rounded-capsule border-0 bg-surface-popover px-2.5 text-caption text-fg ring-1 ring-line-hair"
            />
          </div>

          <div className="flex justify-end gap-1.5">
            <Button type="button" size="small" variant="ghost" onClick={() => setForm(null)}>
              Cancel
            </Button>
            <Button
              type="button"
              size="small"
              variant="primary"
              disabled={create.isPending || update.isPending}
              data-slot="routine-save-button"
              onClick={handleSubmit}
            >
              {form.mode === "create" ? "Create routine" : "Save changes"}
            </Button>
          </div>
        </div>
      )}

      {/* Existing Routines list */}
      {routines.length === 0 ? (
        <div
          data-slot="routines-empty"
          className="rounded-card bg-fill-regular px-3 py-2.5 text-body-sm text-fg-subtle"
        >
          No triggers configured yet. Add a Schedule, Condition, or Webhook above or ask in chat.
        </div>
      ) : (
        <div className="overflow-hidden rounded-card bg-fill-regular">
          {routines.map((routine, index) => (
            <div
              key={routine.id}
              data-slot="routine-row"
              data-routine-id={routine.id}
              data-trigger-kind={routine.trigger.kind}
              data-enabled={routine.enabled ? "true" : "false"}
              className={cn(
                "flex flex-col gap-1.5 px-3 py-2.5",
                index > 0 && "border-t border-line-hair",
              )}
            >
              <div className="flex items-center gap-2">
                <span className="grid size-6 flex-none place-items-center rounded-tile bg-surface-card">
                  <TriggerIcon kind={routine.trigger.kind} />
                </span>
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-body font-medium text-fg">{routine.name}</span>
                  <span className="truncate font-mono text-caption text-fg-subtle">
                    {formatTriggerSummary(routine.trigger)}
                  </span>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={routine.enabled}
                  aria-label={`Toggle ${routine.name}`}
                  data-slot="routine-toggle-switch"
                  disabled={toggle.isPending}
                  onClick={() =>
                    toggle.mutate({
                      routineId: routine.id,
                      enabled: !routine.enabled,
                      expectedVersion: routine.version,
                    })
                  }
                  className={cn(
                    "inline-flex h-6 cursor-pointer items-center rounded-capsule border-0 px-2 text-caption font-medium ring-1 ring-line-hair",
                    routine.enabled
                      ? "bg-fill-segment-on text-fg"
                      : "bg-surface-card text-fg-subtle",
                  )}
                >
                  {routine.enabled ? "On" : "Off"}
                </button>
                <button
                  type="button"
                  aria-label={`Edit ${routine.name}`}
                  data-slot="routine-edit-button"
                  onClick={() => setForm(formStateFromRoutine(routine))}
                  className="grid size-6 cursor-pointer place-items-center rounded-capsule border-0 bg-transparent text-fg-subtle hover:bg-fill-hover hover:text-fg"
                >
                  <Pencil aria-hidden="true" className="size-3.5" />
                </button>
                <button
                  type="button"
                  aria-label={`Delete ${routine.name}`}
                  data-slot="routine-delete-button"
                  disabled={remove.isPending}
                  onClick={() =>
                    remove.mutate(
                      { routineId: routine.id, expectedVersion: routine.version },
                      {
                        onSuccess() {
                          toast.success(`Deleted routine "${routine.name}".`);
                        },
                      },
                    )
                  }
                  className="grid size-6 cursor-pointer place-items-center rounded-capsule border-0 bg-transparent text-fg-subtle hover:bg-fill-hover hover:text-danger"
                >
                  <Trash2 aria-hidden="true" className="size-3.5" />
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 pl-8 text-caption text-fg-subtle">
                <span>{formatModelSlotLabel(routine.modelSlot)}</span>
                <span>·</span>
                <span>{formatCooldownLabel(routine.cooldownMs)}</span>
                {routine.conditionState && (
                  <>
                    <span>·</span>
                    <span data-slot="routine-condition-state">
                      {formatConditionStateLabel(routine.conditionState.state)}
                    </span>
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
