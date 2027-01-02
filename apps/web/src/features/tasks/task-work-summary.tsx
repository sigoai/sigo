import type { TaskWork } from "@sigo/tasks/contract";

import { AgentMark, cn } from "../../ui/index.ts";
import { verboseTimeAgo } from "../workspaces/workspace-invitations.ts";
import { formatTaskUpdatedTime } from "./task-glyphs.tsx";

export function TaskWorkSummary({
  work,
  now,
  detail = false,
  className,
}: {
  readonly work: TaskWork;
  readonly now: number;
  readonly detail?: boolean;
  readonly className?: string | undefined;
}) {
  const name = `${work.agentName} on ${work.environmentName}`;
  const started = verboseTimeAgo(work.startedAt, now);
  const elapsed = formatTaskUpdatedTime(work.startedAt, now);
  return (
    <span
      title={`${name}, started ${started}`}
      className={cn(
        "inline-flex min-w-0 gap-1.5",
        detail
          ? "items-start px-2 py-1.5 text-body leading-4.5 wrap-anywhere"
          : "items-center text-label text-fg-muted",
        className,
      )}
    >
      <AgentMark agent={work.agentName.replaceAll(" ", "-")} size="sm" aria-hidden />
      {detail ? (
        <span>
          {name}
          <span className="block text-label text-fg-subtle">Started {started}</span>
        </span>
      ) : (
        <span className="truncate">
          {name}, {elapsed}
        </span>
      )}
    </span>
  );
}
