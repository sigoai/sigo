import {
  type ConditionOperator,
  type RepositoryConditionMetric,
  type RoutineModelSlot,
} from "@sigo/routines/contract";
import { formatTriggerKindLabel } from "@sigo/routines/headless";
import { X } from "lucide-react";

import { Button, cn, INSET_GROUP_CLASS } from "../../ui/index.ts";
import type { RoutineFormState } from "./routine-form.ts";

export function RoutineEditorForm({
  form,
  setForm,
  createPending,
  updatePending,
  onSubmit,
}: {
  readonly form: RoutineFormState;
  readonly setForm: (next: RoutineFormState | null) => void;
  readonly createPending: boolean;
  readonly updatePending: boolean;
  readonly onSubmit: () => void;
}) {
  return (
    <div
      data-slot="routine-editor-form"
      className={cn(INSET_GROUP_CLASS, "flex flex-col gap-2.5 p-3")}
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
          <div className="flex gap-0.5 self-start rounded-capsule bg-fill-segment p-0.5">
            <button
              type="button"
              data-slot="routine-schedule-mode-cron"
              onClick={() => setForm({ ...form, scheduleKind: "cron" })}
              className={cn(
                "h-6 cursor-pointer rounded-capsule border-0 px-2.5 text-caption",
                form.scheduleKind === "cron"
                  ? "bg-fill-segment-on font-semibold text-fg"
                  : "bg-transparent text-fg-muted",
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
                  : "bg-transparent text-fg-muted",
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
          <div className="flex gap-0.5 self-start rounded-capsule bg-fill-segment p-0.5">
            <button
              type="button"
              data-slot="routine-condition-source-repo"
              onClick={() => setForm({ ...form, conditionSourceKind: "repository" })}
              className={cn(
                "h-6 cursor-pointer rounded-capsule border-0 px-2.5 text-caption",
                form.conditionSourceKind === "repository"
                  ? "bg-fill-segment-on font-semibold text-fg"
                  : "bg-transparent text-fg-muted",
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
                  : "bg-transparent text-fg-muted",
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
                  onChange={(event) => setForm({ ...form, connectorToolName: event.target.value })}
                  aria-label="View-only connector tool"
                  placeholder="github_list_issues"
                  className="h-7 min-w-0 flex-1 rounded-capsule border-0 bg-surface-popover px-2.5 font-mono text-caption text-fg ring-1 ring-line-hair"
                />
                <input
                  type="text"
                  value={form.connectorMetric}
                  onChange={(event) => setForm({ ...form, connectorMetric: event.target.value })}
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
            Checked deterministically without calling a model. Captures an initial Armed baseline
            without firing on creation or wake.
          </span>
        </div>
      )}

      {form.triggerKind === "webhook" && (
        <div className="flex flex-col gap-1.5">
          <span className="text-caption text-fg-subtle">
            Generates a sealed X25519 URL shown once on creation. Incoming payloads are marked as
            untrusted external content.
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
