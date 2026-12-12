import {
  TASK_PRIORITY_LABELS,
  type TaskPriority,
  type TaskStatusCategory,
  type TaskStatusRow,
} from "@sigo/tasks/contract";

import { cn, statusTone } from "../../ui/index.ts";

// Reusable Task status glyphs, priority icons, owner avatars, and compact date/time formatters
// matching DeskTaskList and DeskNewTask (Decisions 0071, 0072, 0124; shared with SIGO-654 / SIGO-655).

const SHORT_MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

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

function statusVisual(status: Pick<TaskStatusRow, "category" | "anchor">): {
  readonly colorClass: string;
  readonly dashed: boolean;
  readonly pie: string;
  readonly mark: string;
} {
  switch (status.category) {
    case "backlog":
      return { colorClass: "text-fg-subtle", dashed: true, pie: "", mark: "" };
    case "unstarted":
      return { colorClass: "text-fg-subtle", dashed: false, pie: "", mark: "" };
    case "started": {
      if (status.anchor === "in_review") {
        return {
          colorClass: "text-accent",
          dashed: false,
          pie: piePath(0.75, 3.5),
          mark: "",
        };
      }
      if (status.anchor === "changes_requested") {
        return {
          colorClass: "text-status-attention",
          dashed: false,
          pie: piePath(0.75, 3.5),
          mark: "",
        };
      }
      return {
        colorClass: statusTone("active"),
        dashed: false,
        pie: piePath(0.5, 3.5),
        mark: "",
      };
    }
    case "completed":
      return {
        colorClass: "text-status-done",
        dashed: false,
        pie: piePath(1, 7),
        mark: "M5.2 8.3l1.9 1.9 3.7-4.1",
      };
    case "canceled":
      return {
        colorClass: "text-fg-subtle",
        dashed: false,
        pie: piePath(1, 7),
        mark: "M5.9 5.9l4.2 4.2M10.1 5.9l-4.2 4.2",
      };
  }
}

export function TaskStatusGlyph({
  status,
  category,
  size = "default",
  className,
}: {
  readonly status?: Pick<TaskStatusRow, "category" | "anchor"> | undefined;
  readonly category?: TaskStatusCategory | undefined;
  readonly size?: "sm" | "default" | undefined;
  readonly className?: string | undefined;
}) {
  const resolved: Pick<TaskStatusRow, "category" | "anchor"> = status ?? {
    category: category ?? "unstarted",
    anchor: null,
  };
  const visual = statusVisual(resolved);
  return (
    <svg
      viewBox="0 0 16 16"
      aria-hidden="true"
      className={cn(
        "flex-none",
        size === "sm" ? "size-3" : "size-3.5",
        visual.colorClass,
        className,
      )}
    >
      <circle
        cx="8"
        cy="8"
        r="6.25"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeDasharray={visual.dashed ? "1.6 1.7" : undefined}
      />
      {visual.pie && <path d={visual.pie} fill="currentColor" />}
      {visual.mark && (
        <path
          d={visual.mark}
          fill="none"
          className="stroke-surface-card"
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
    </svg>
  );
}

const PRIORITY_LEVEL: Readonly<Record<TaskPriority, number>> = {
  urgent: 0,
  high: 3,
  medium: 2,
  low: 1,
  none: 0,
};

export function TaskPriorityIcon({
  priority,
  size = "default",
  withRole = true,
  className,
}: {
  readonly priority: TaskPriority;
  readonly size?: "sm" | "default" | undefined;
  readonly withRole?: boolean | undefined;
  readonly className?: string | undefined;
}) {
  const label = `Priority: ${TASK_PRIORITY_LABELS[priority]}`;
  const level = PRIORITY_LEVEL[priority];
  const iconSizeClass = size === "sm" ? "size-3" : "size-3.5";

  return (
    <span
      {...(withRole ? { role: "img", "aria-label": label, title: label } : { "aria-hidden": true })}
      className={cn(
        "grid flex-none place-items-center",
        size === "sm" ? "size-3.5" : "size-4",
        className,
      )}
    >
      {priority === "urgent" ? (
        <svg viewBox="0 0 16 16" aria-hidden="true" className={iconSizeClass}>
          <rect x="1.5" y="1.5" width="13" height="13" rx="3" className="fill-status-attention" />
          <path
            d="M8 4.5v4.5M8 11.4v.1"
            fill="none"
            className="stroke-fg-on-accent"
            strokeWidth="2"
            strokeLinecap="round"
          />
        </svg>
      ) : priority === "none" ? (
        <svg viewBox="0 0 16 16" aria-hidden="true" className={cn(iconSizeClass, "text-fg-subtle")}>
          <path
            d="M2.5 8h2M7 8h2M11.5 8h2"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
        </svg>
      ) : (
        <svg viewBox="0 0 16 16" aria-hidden="true" className={iconSizeClass}>
          <rect
            x="2"
            y="9"
            width="3"
            height="4.5"
            rx="0.8"
            className={level >= 1 ? "fill-fg-muted" : "fill-fill-strong"}
          />
          <rect
            x="6.5"
            y="6"
            width="3"
            height="7.5"
            rx="0.8"
            className={level >= 2 ? "fill-fg-muted" : "fill-fill-strong"}
          />
          <rect
            x="11"
            y="3"
            width="3"
            height="10.5"
            rx="0.8"
            className={level >= 3 ? "fill-fg-muted" : "fill-fill-strong"}
          />
        </svg>
      )}
    </span>
  );
}

export function TaskOwnerAvatar({
  name,
  size = "default",
  withRole = true,
  className,
}: {
  readonly name: string | null | undefined;
  readonly size?: "xs" | "sm" | "default" | undefined;
  readonly withRole?: boolean | undefined;
  readonly className?: string | undefined;
}) {
  const assigned = typeof name === "string" && name.trim().length > 0;
  const letter = assigned ? name.trim().slice(0, 1).toLocaleUpperCase() : "";
  const label = assigned ? `Owner: ${name.trim()}` : "Unassigned";
  const sizeClass = size === "xs" ? "size-3.5" : size === "sm" ? "size-4.5" : "size-5";

  return (
    <span
      {...(withRole ? { role: "img", "aria-label": label, title: label } : { "aria-hidden": true })}
      className={cn(
        "grid flex-none place-items-center rounded-capsule text-caption font-semibold",
        sizeClass,
        assigned ? "bg-fill-strong text-fg" : "border border-dashed border-fg-subtle",
        className,
      )}
    >
      {letter}
    </span>
  );
}

/** Formats an ISO `YYYY-MM-DD` due date as a compact month + day label (e.g. `Dec 5`). */
export function formatShortDueDate(isoDate: string): string {
  const parts = isoDate.split("-");
  const monthIndex = Number(parts[1]) - 1;
  const day = Number(parts[2]);
  const monthName = SHORT_MONTHS[monthIndex];
  if (!monthName || !Number.isFinite(day)) return isoDate;
  return `${monthName} ${String(day)}`;
}

/** Compact relative elapsed time matching DeskTaskList (`now`, `4m`, `2h`, `3d`). */
export function formatTaskUpdatedTime(updatedAt: number, now: number = Date.now()): string {
  const diffSec = Math.max(0, Math.floor((now - updatedAt) / 1000));
  if (diffSec < 60) return "now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${String(diffMin)}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${String(diffHr)}h`;
  const diffDays = Math.floor(diffHr / 24);
  if (diffDays < 30) return `${String(diffDays)}d`;
  const date = new Date(updatedAt);
  const monthName = SHORT_MONTHS[date.getUTCMonth()] ?? "";
  return `${monthName} ${String(date.getUTCDate())}`;
}
