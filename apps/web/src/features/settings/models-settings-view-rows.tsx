import { ChevronRight } from "lucide-react";

import { Button, buttonVariants, cn, SettingsRow } from "../../ui/index.ts";
import { ProviderMarkIcon } from "../bots/add-provider/provider-marks.tsx";
import { BOT_SETTINGS_FIX_ACTION_CLASS } from "../bots/bot-settings-section.tsx";
import type {
  ModelsComputerSectionView,
  ModelsProviderProblem,
  ModelsProviderRowAction,
  ModelsProviderRowView,
  ModelsSettingsPageViewProps,
} from "./models-settings-view.tsx";

// Rows of Settings › Models (DeskModels, decision 0165): a Needs attention row says the provider, the computer, the
// problem and who it affects, with one fix; an inventory row says the provider, its detail and who uses it.

type RowHandlers = Pick<ModelsSettingsPageViewProps, "onSelectRow" | "onRowAction">;

/** A 7px state dot and its word, colored by tone (decision 0165). */
function ProblemState({ problem, full }: { problem: ModelsProviderProblem; full: boolean }) {
  return (
    <>
      <span
        aria-hidden="true"
        className={cn(
          "size-1.75 flex-none rounded-capsule",
          problem.tone === "danger" ? "bg-danger" : "bg-status-attention",
        )}
      />
      <span className="min-w-0 truncate">
        <span className={problem.tone === "danger" ? "text-danger" : "text-status-attention"}>
          {full ? problem.state : problem.short}
        </span>
        {full && ` · ${problem.impact}`}
      </span>
    </>
  );
}

/** The fix: a light button under Needs attention, accent text on a quiet inventory row. */
function FixAction({
  environmentId,
  row,
  action,
  quiet,
  onRowAction,
}: {
  environmentId: string;
  row: ModelsProviderRowView;
  action: ModelsProviderRowAction;
  quiet: boolean;
  onRowAction: ModelsSettingsPageViewProps["onRowAction"];
}) {
  const className = cn(
    quiet
      ? cn(BOT_SETTINGS_FIX_ACTION_CLASS, "-mr-1.5 rounded-inner px-1.5 font-medium")
      : cn(buttonVariants({ variant: "secondary", size: "small" }), "no-underline"),
    "relative",
  );
  if (action.kind === "add_credit" && action.url)
    return (
      <a
        href={action.url}
        target="_blank"
        rel="noreferrer"
        data-slot={quiet ? "models-provider-row-action" : "button"}
        data-variant={quiet ? undefined : "secondary"}
        className={className}
      >
        {action.label}
      </a>
    );
  return quiet ? (
    <button
      type="button"
      data-slot="models-provider-row-action"
      onClick={() => onRowAction(environmentId, row, action)}
      className={className}
    >
      {action.label}
    </button>
  ) : (
    <Button
      type="button"
      variant="secondary"
      size="small"
      onClick={() => onRowAction(environmentId, row, action)}
    >
      {action.label}
    </Button>
  );
}

/** Needs attention row: provider and computer, the problem and who it affects, one fix (decision 0165). */
export function AttentionRow({
  computer,
  row,
  onRowAction,
}: {
  computer: ModelsComputerSectionView;
  row: ModelsProviderRowView;
  onRowAction: ModelsSettingsPageViewProps["onRowAction"];
}) {
  const { problem, action } = row;
  if (!problem) return null;
  return (
    <SettingsRow
      data-slot="models-attention-row"
      data-provider-id={row.providerId ?? row.codingPlan ?? row.id}
      leading={<ProviderMarkIcon markId={row.markId} className="size-3.75 text-fg" />}
      label={
        <span className="flex min-w-0 items-center gap-2 whitespace-nowrap">
          <span className="truncate">{row.name}</span>
          {/* fg-muted, not fg-subtle: 12px text on a Settings block needs 4.5:1 in dark mode. */}
          <span className="text-label text-fg-muted">on {computer.name}</span>
        </span>
      }
      description={
        <span className="flex min-w-0 items-center gap-1.5 whitespace-nowrap">
          <ProblemState problem={problem} full />
        </span>
      }
    >
      {action && (
        <FixAction
          environmentId={computer.environmentId}
          row={row}
          action={action}
          quiet={false}
          onRowAction={onRowAction}
        />
      )}
    </SettingsRow>
  );
}

/** Compact inventory row: name, detail, `Used by …`, chevron when it opens Manage (decision 0165). */
export function ProviderRow({
  environmentId,
  row,
  onSelectRow,
  onRowAction,
}: RowHandlers & { environmentId: string; row: ModelsProviderRowView }) {
  const { problem, action } = row;
  const quietFix = problem !== undefined && !problem.loud && action !== undefined;
  const opens = row.kind === "api_key" && row.credentialId !== undefined;
  const text = (
    <>
      <span className="flex-none text-body text-fg">{row.name}</span>
      <span className="flex min-w-0 items-center gap-1.5 text-label text-fg-muted">
        {problem?.loud ? (
          <ProblemState problem={problem} full={false} />
        ) : (
          <span className="min-w-0 truncate">
            {problem ? `${problem.state} · ${problem.impact}` : row.detail}
          </span>
        )}
      </span>
    </>
  );
  return (
    <SettingsRow
      data-slot="models-provider-row"
      data-provider-kind={row.kind}
      data-provider-id={row.providerId ?? row.codingPlan ?? row.id}
      className="relative min-h-row-comfy py-1.5"
      leading={<ProviderMarkIcon markId={row.markId} className="size-3.75 text-fg" />}
      label={
        opens ? (
          <button
            type="button"
            data-slot="models-provider-row-trigger"
            onClick={() => onSelectRow(environmentId, row)}
            // The trigger stretches over the whole row; the fix action sits above it.
            className="flex w-full min-w-0 cursor-pointer items-center gap-2 border-0 bg-transparent p-0 text-left whitespace-nowrap outline-none after:absolute after:inset-0 after:rounded-inner focus-visible:after:ring-2 focus-visible:after:ring-line-focus"
          >
            {text}
          </button>
        ) : (
          <span className="flex min-w-0 items-center gap-2 whitespace-nowrap">{text}</span>
        )
      }
    >
      {quietFix ? (
        <FixAction
          environmentId={environmentId}
          row={row}
          action={action}
          quiet
          onRowAction={onRowAction}
        />
      ) : (
        row.usedBy && <span className="text-label whitespace-nowrap">{row.usedBy}</span>
      )}
      {opens && <ChevronRight aria-hidden="true" className="size-3 flex-none text-fg-subtle" />}
    </SettingsRow>
  );
}
