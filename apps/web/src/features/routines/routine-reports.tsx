import { clockTime, dayLabel } from "@sigo/routines/headless";
import { ChevronRight } from "lucide-react";

import type { OpenRoutine } from "./routine-detail.tsx";

export interface RoutineReports {
  readonly conversations: readonly OpenRoutine[];
  readonly now: number;
  readonly open: (selection: OpenRoutine) => void;
}

export function RoutineReportRow({
  selection,
  reports,
}: {
  readonly selection: OpenRoutine;
  readonly reports: RoutineReports;
}) {
  const { hit, name } = selection;
  if (hit.state.kind !== "reported") return null;
  const when = hit.createdAt;
  return (
    <button
      type="button"
      data-slot="routine-report"
      onClick={() => reports.open(selection)}
      className="-my-1 flex min-h-7 max-w-full cursor-pointer items-center gap-2 self-center rounded-row border-0 bg-transparent px-2 text-label text-fg-subtle hover:bg-fill-hover hover:text-fg"
    >
      <time className="flex-none">
        {dayLabel(when, reports.now)}, {clockTime(when)}
      </time>
      <span className="max-w-[40%] truncate font-medium text-fg-muted">{name}</span>
      <span className="min-w-0 truncate text-fg-muted">
        {hit.state.report.trim().split(/\r?\n/, 1)[0]}
      </span>
      <ChevronRight aria-hidden="true" className="size-3 flex-none" />
    </button>
  );
}
