import {
  taskStatusPieFraction,
  type TaskStatusColor,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import type { KeyboardEvent, MouseEvent } from "react";

import type { StatusRowModel } from "./status-picker-model.ts";

const STATUS_COLOR_VALUE: Readonly<Record<TaskStatusColor, string>> = {
  "label-gray": "var(--label-gray)",
  "label-red": "var(--label-red)",
  "label-orange": "var(--label-orange)",
  "label-yellow": "var(--label-yellow)",
  "label-green": "var(--label-green)",
  "label-teal": "var(--label-teal)",
  "label-blue": "var(--label-blue)",
  "label-violet": "var(--label-violet)",
};

function piePath(fraction: number, radius: number): string {
  if (fraction <= 0) return "";
  if (fraction >= 1) {
    return `M${String(8 - radius)} 8a${String(radius)} ${String(radius)} 0 1 0 ${String(2 * radius)} 0a${String(radius)} ${String(radius)} 0 1 0 ${String(-2 * radius)} 0Z`;
  }
  const angle = 2 * Math.PI * fraction;
  const x = (8 + radius * Math.sin(angle)).toFixed(2);
  const y = (8 - radius * Math.cos(angle)).toFixed(2);
  const largeArc = fraction > 0.5 ? 1 : 0;
  return `M8 8L8 ${String(8 - radius)}A${String(radius)} ${String(radius)} 0 ${String(largeArc)} 1 ${x} ${y}Z`;
}

export function StatusPickerGlyph({
  status,
  statuses,
}: {
  readonly status: TaskStatusRow;
  readonly statuses: readonly TaskStatusRow[];
}) {
  const fraction = status.category === "started" ? taskStatusPieFraction(status, statuses) : 0;
  const pie =
    status.category === "started"
      ? piePath(fraction, 3.5)
      : status.category === "completed" || status.category === "canceled"
        ? piePath(1, 7)
        : "";
  const mark =
    status.category === "completed"
      ? "M5.2 8.3l1.9 1.9 3.7-4.1"
      : status.category === "canceled"
        ? "M5.9 5.9l4.2 4.2M10.1 5.9l-4.2 4.2"
        : "";
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      aria-hidden="true"
      className="status-picker-glyph"
      style={{ color: STATUS_COLOR_VALUE[status.color] }}
    >
      <circle
        cx="8"
        cy="8"
        r="6.25"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeDasharray={status.category === "backlog" ? "1.6 1.7" : undefined}
      />
      {pie && <path d={pie} fill="currentColor" />}
      {mark && <path d={mark} className="status-picker-glyph-mark" />}
    </svg>
  );
}

export function StatusPickerCheckMark() {
  return (
    <svg
      width="10"
      height="10"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3.5 8.5 6.5 11.5 12.5 4.5" />
    </svg>
  );
}

function CurrentCheck() {
  return (
    <svg
      role="img"
      aria-label="Current"
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="status-picker-current"
    >
      <path d="M3.5 8.5l3 3 6-7" />
    </svg>
  );
}

export function StatusPickerRow({
  row,
  multi,
  active,
  aboutId,
  domId,
  statuses,
  onActivate,
  onChoose,
  onKeyDown,
}: {
  readonly row: StatusRowModel;
  readonly multi: boolean;
  readonly active: boolean;
  readonly aboutId: string;
  readonly domId: string;
  readonly statuses: readonly TaskStatusRow[];
  readonly onActivate: () => void;
  readonly onChoose: () => void;
  readonly onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
}) {
  const matchText = row.matchPre + row.matchHit + row.matchPost;
  const aria = multi
    ? `${row.status.name}, ${String(row.count)} Tasks`
    : `${row.status.name}${row.hasMatch && matchText ? ", " + matchText : ""}${row.isCurrent ? ", current" : ""}`;
  return (
    <div
      id={domId}
      role="option"
      tabIndex={-1}
      aria-selected={multi ? undefined : row.isCurrent}
      aria-checked={multi ? row.isOn : undefined}
      aria-label={aria}
      aria-describedby={active ? aboutId : undefined}
      data-active={active ? "true" : undefined}
      data-status-id={row.status.id}
      onMouseEnter={onActivate}
      onFocus={onActivate}
      onMouseDown={(event: MouseEvent<HTMLDivElement>) => event.preventDefault()}
      onKeyDown={onKeyDown}
      onClick={onChoose}
      className="status-picker-row"
    >
      {multi && (
        <span
          aria-hidden="true"
          className="status-picker-mark"
          data-on={row.isOn ? "true" : undefined}
          data-faint={row.isFaint ? "true" : undefined}
        >
          {row.isOn && <StatusPickerCheckMark />}
        </span>
      )}
      <StatusPickerGlyph status={row.status} statuses={statuses} />{" "}
      <span className="status-picker-name" data-shrink={row.hasMatch ? "false" : "true"}>
        {row.pre}
        {row.hit && <span className="status-picker-hit">{row.hit}</span>}
        {row.post}
      </span>
      {row.hasMatch && (
        <>
          {" "}
          <span className="status-picker-match">
            {row.matchPre}
            {row.matchHit && <span className="status-picker-hit">{row.matchHit}</span>}
            {row.matchPost}
          </span>
        </>
      )}
      {multi && <span className="status-picker-count" data-count={String(row.count)} />}
      {row.isCurrent && <CurrentCheck />}
    </div>
  );
}
