import { type ConditionOperator, type RepositoryConditionMetric } from "@sigo/routines/contract";
import { ChevronRight } from "lucide-react";
import { useState, type ReactNode } from "react";

import { cn } from "../../ui/index.ts";
import {
  BOT_SETTINGS_FIELD_LABEL_CLASS,
  BOT_SETTINGS_INPUT_CLASS,
} from "../bots/bot-settings-section.tsx";
import type { RoutineFormState, RoutineRepeat } from "./routine-form.ts";
import { formatPresetHelp, localOffsetMinutes } from "./routine-schedule.ts";

const HELP_CLASS = "text-caption text-fg-subtle";
const MONO_INPUT_CLASS = cn(BOT_SETTINGS_INPUT_CLASS, "font-mono text-label");

export type SetForm = (patch: Partial<RoutineFormState>) => void;

/** One control under its visible label; the label wraps the control, so it is the accessible name. */
export function Field({
  label,
  help,
  children,
}: {
  readonly label: string;
  readonly help?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <label className="flex flex-col gap-1.25">
      <span className={BOT_SETTINGS_FIELD_LABEL_CLASS}>{label}</span>
      {children}
      {help !== undefined && <span className={HELP_CLASS}>{help}</span>}
    </label>
  );
}

/** Several controls under one visible label; each control keeps its own `aria-label`. */
export function FieldGroup({
  label,
  help,
  children,
}: {
  readonly label: string;
  readonly help?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-col gap-1.25">
      <span className={BOT_SETTINGS_FIELD_LABEL_CLASS}>{label}</span>
      {children}
      {help !== undefined && <span className={HELP_CLASS}>{help}</span>}
    </div>
  );
}

export function ScheduleFields({
  form,
  set,
}: {
  readonly form: RoutineFormState;
  readonly set: SetForm;
}) {
  const preset = form.repeat !== "interval" && form.repeat !== "cron" ? form.repeat : null;
  const help = preset
    ? formatPresetHelp(preset, form.time, localOffsetMinutes())
    : form.repeat === "cron"
      ? "Cron runs in UTC."
      : "Minutes between runs.";
  return (
    <FieldGroup label="Repeat" help={help}>
      <div className="flex gap-1.5">
        <select
          aria-label="Repeat"
          value={form.repeat}
          onChange={(event) => set({ repeat: event.target.value as RoutineRepeat })}
          data-slot="routine-repeat-select"
          className={cn(BOT_SETTINGS_INPUT_CLASS, "flex-1")}
        >
          <option value="daily">Every day</option>
          <option value="weekdays">Every weekday</option>
          <option value="monday">Every Monday</option>
          <option value="interval">Every few minutes</option>
          <option value="cron">Custom (cron)</option>
        </select>
        {preset && (
          <input
            type="time"
            aria-label="Time"
            value={form.time}
            onChange={(event) => set({ time: event.target.value })}
            data-slot="routine-time-input"
            className={cn(BOT_SETTINGS_INPUT_CLASS, "w-28 flex-none")}
          />
        )}
        {form.repeat === "interval" && (
          <input
            type="number"
            min={1}
            aria-label="Minutes"
            value={form.intervalMinutes}
            onChange={(event) => set({ intervalMinutes: event.target.value })}
            data-slot="routine-interval-input"
            className={cn(BOT_SETTINGS_INPUT_CLASS, "w-20 flex-none")}
          />
        )}
      </div>
      {form.repeat === "cron" && (
        <input
          type="text"
          aria-label="Cron expression (UTC)"
          value={form.cron}
          onChange={(event) => set({ cron: event.target.value })}
          placeholder="0 9 * * 1-5"
          data-slot="routine-cron-input"
          className={MONO_INPUT_CLASS}
        />
      )}
    </FieldGroup>
  );
}

export function ConditionFields({
  form,
  set,
}: {
  readonly form: RoutineFormState;
  readonly set: SetForm;
}) {
  const repository = form.conditionSourceKind === "repository";
  return (
    <>
      <FieldGroup label="Watch">
        <select
          aria-label="Source"
          value={form.conditionSourceKind}
          onChange={(event) =>
            set({ conditionSourceKind: event.target.value as "repository" | "connector" })
          }
          data-slot="routine-condition-source-select"
          className={BOT_SETTINGS_INPUT_CLASS}
        >
          <option value="repository">Repository</option>
          <option value="connector">Connected service</option>
        </select>
        {repository ? (
          <input
            type="text"
            aria-label="Repository path"
            value={form.repoPath}
            onChange={(event) => set({ repoPath: event.target.value })}
            data-slot="routine-repo-path-input"
            className={MONO_INPUT_CLASS}
          />
        ) : (
          <>
            <input
              type="text"
              aria-label="Connection ID"
              value={form.connectionId}
              onChange={(event) => set({ connectionId: event.target.value })}
              placeholder="Connection ID"
              data-slot="routine-connection-id-input"
              className={MONO_INPUT_CLASS}
            />
            <div className="flex gap-1.5">
              <input
                type="text"
                aria-label="View-only connector tool"
                value={form.connectorToolName}
                onChange={(event) => set({ connectorToolName: event.target.value })}
                placeholder="github_list_issues"
                className={cn(MONO_INPUT_CLASS, "flex-1")}
              />
              <input
                type="text"
                aria-label="Metric name"
                value={form.connectorMetric}
                onChange={(event) => set({ connectorMetric: event.target.value })}
                placeholder="open_issues"
                className={cn(BOT_SETTINGS_INPUT_CLASS, "w-28 flex-none")}
              />
            </div>
          </>
        )}
      </FieldGroup>
      <FieldGroup
        label="Run when"
        help="Checked without calling a model. Creating or waking it only records a baseline."
      >
        <div className="flex gap-1.5">
          {repository && (
            <select
              aria-label="Repository metric"
              value={form.repoMetric}
              onChange={(event) =>
                set({ repoMetric: event.target.value as RepositoryConditionMetric })
              }
              className={cn(BOT_SETTINGS_INPUT_CLASS, "flex-1")}
            >
              <option value="behind_count">Behind count</option>
              <option value="dirty_files">Dirty files</option>
              <option value="branch_changed">Branch changed</option>
              <option value="ci_failed">CI failed</option>
              <option value="open_prs">Open PRs</option>
            </select>
          )}
          <select
            aria-label="Condition operator"
            value={form.operator}
            onChange={(event) => set({ operator: event.target.value as ConditionOperator })}
            className={cn(BOT_SETTINGS_INPUT_CLASS, repository ? "w-auto flex-none" : "flex-1")}
          >
            <option value="gte">&gt;=</option>
            <option value="gt">&gt;</option>
            <option value="lte">&lt;=</option>
            <option value="lt">&lt;</option>
            <option value="increased">Increased by</option>
            <option value="changed">Changed</option>
          </select>
          {form.operator !== "changed" && (
            <input
              type="number"
              aria-label="Threshold"
              value={form.threshold}
              onChange={(event) => set({ threshold: event.target.value })}
              data-slot="routine-threshold-input"
              className={cn(BOT_SETTINGS_INPUT_CLASS, "w-16 flex-none")}
            />
          )}
        </div>
      </FieldGroup>
      {form.operator !== "changed" && (
        <Field label="Re-arm at (optional)" help="Leave empty to re-arm automatically.">
          <input
            type="number"
            value={form.rearmThreshold}
            onChange={(event) => set({ rearmThreshold: event.target.value })}
            placeholder="Auto"
            data-slot="routine-rearm-input"
            className={BOT_SETTINGS_INPUT_CLASS}
          />
        </Field>
      )}
    </>
  );
}

export function WebhookFields({
  form,
  set,
}: {
  readonly form: RoutineFormState;
  readonly set: SetForm;
}) {
  const [signaturesOpen, setSignaturesOpen] = useState(false);
  return (
    <div className="flex flex-col gap-2">
      <span className={HELP_CLASS}>
        A webhook URL is created when you save. It is shown once, so copy it then. What it receives
        reaches the Bot as untrusted content.
      </span>
      <button
        type="button"
        aria-expanded={signaturesOpen}
        onClick={() => setSignaturesOpen((open) => !open)}
        data-slot="routine-signatures-toggle"
        className="inline-flex cursor-pointer items-center gap-1 self-start rounded-inner border-0 bg-transparent p-0 text-label font-medium text-accent outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
      >
        Verify signatures (optional)
        <ChevronRight
          aria-hidden="true"
          className={cn("size-3 flex-none transition-transform", signaturesOpen && "rotate-90")}
        />
      </button>
      {signaturesOpen && (
        <>
          <Field label="Signature header">
            <input
              type="text"
              value={form.hmacHeader}
              onChange={(event) => set({ hmacHeader: event.target.value })}
              placeholder="x-hub-signature-256"
              data-slot="routine-hmac-header-input"
              className={MONO_INPUT_CLASS}
            />
          </Field>
          <Field label="Signing secret" help="Stored encrypted locally.">
            <input
              type="password"
              value={form.hmacSecret}
              onChange={(event) => set({ hmacSecret: event.target.value })}
              data-slot="routine-hmac-secret-input"
              className={BOT_SETTINGS_INPUT_CLASS}
            />
          </Field>
        </>
      )}
    </div>
  );
}
