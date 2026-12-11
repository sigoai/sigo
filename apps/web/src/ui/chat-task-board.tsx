import type { ChatEntry, ChatPlanTask } from "@sigo/conversations/headless";
import { ChevronRight } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { thinScrollPointer } from "./lib/thin-scroll.ts";
import { cn } from "./lib/utils.ts";

type ChatPlan = Extract<ChatEntry, { kind: "plan" }>;

const STATUS_NAME: Record<ChatPlanTask["status"], string> = {
  pending: "",
  in_progress: ", in progress",
  completed: ", done",
};

const ROW_STATE: Record<ChatPlanTask["status"], string> = {
  completed: "text-fg-subtle",
  in_progress: "bg-fill-faint font-medium text-fg",
  pending: "text-fg-muted",
};

/** A task's state icon (decision 0117): a bare check when done, an accent arc on a ring in progress, a ring until then. */
function TaskIcon({ status }: { status: ChatPlanTask["status"] }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      className={cn("size-4 flex-none", status === "in_progress" && "animate-spin")}
    >
      {status === "completed" ? (
        <path
          d="M3.5 8.4l3 3 6-6.6"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ) : (
        <circle
          cx="8"
          cy="8"
          r="6.25"
          stroke="currentColor"
          strokeWidth="1.5"
          className="text-line"
        />
      )}
      {status === "in_progress" && (
        <path
          d="M8 1.75a6.25 6.25 0 0 1 6.25 6.25"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          className="text-accent"
        />
      )}
    </svg>
  );
}

/** The plan's tasks in order, each named with its state for screen readers; past six the list scrolls. */
export function ChatTaskList({
  tasks,
  className,
}: {
  tasks: readonly ChatPlanTask[];
  className?: string;
}) {
  const active = useRef<HTMLLIElement>(null);
  const current = tasks.find(({ status }) => status === "in_progress")?.key;
  // A long plan keeps the task in progress in view as the agent moves down it.
  useEffect(() => {
    active.current?.scrollIntoView?.({ block: "nearest" });
  }, [current]);
  return (
    <ul
      {...thinScrollPointer}
      className={cn(
        "chat-scroll thin-scroll m-0 flex max-h-42 list-none flex-col overflow-y-auto p-0",
        className,
      )}
    >
      {tasks.map((task) => (
        <li
          key={task.key}
          ref={task.key === current ? active : undefined}
          aria-label={`${task.text}${STATUS_NAME[task.status]}`}
          className={cn(
            "-mx-1.5 flex min-h-7 flex-none items-center gap-2.5 rounded-row px-1.5",
            ROW_STATE[task.status],
          )}
        >
          <TaskIcon status={task.status} />
          <span className="min-w-0 truncate">{task.text}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * The running turn's plan, pinned above the working line and the composer (ChatThread board `plan`, decision 0117).
 * Flat on the pane: `surface-card` with a hairline, no elevation. Its header folds it to one line naming the task in
 * progress; `folded` comes from the pane, which keeps it across view switches. While a question is open it folds by
 * itself, and opening it then lasts until the question closes.
 */
export function ChatTaskBoard({
  plan,
  folded,
  onFold,
  asking,
}: {
  plan: ChatPlan;
  folded: boolean;
  onFold: (folded: boolean) => void;
  asking: boolean;
}) {
  // Set by the user while a question is open; the thread remounts the board when the question opens or closes.
  const [override, setOverride] = useState<boolean>();
  const shut = override ?? (asking || folded);
  const done = plan.tasks.filter(({ status }) => status === "completed").length;
  const count = `${done}/${plan.tasks.length}`;
  const toggle = () => (asking ? setOverride(!shut) : onFold(!shut));
  const chevron = (
    <ChevronRight
      aria-hidden="true"
      strokeWidth={2}
      className={cn("size-2.5 flex-none text-fg-subtle", shut ? "-rotate-90" : "rotate-90")}
    />
  );
  return (
    <section
      aria-label="Tasks"
      className="mx-3 mb-2 rounded-card bg-surface-card px-3 text-body-lg leading-5.5 shadow-[inset_0_0_0_1px_var(--line-hair)]"
    >
      {shut ? (
        <button
          type="button"
          aria-expanded="false"
          onClick={toggle}
          className="flex h-9 w-full cursor-pointer items-center gap-2.5 border-0 bg-transparent p-0 text-left text-fg focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none"
        >
          <TaskIcon
            status={
              plan.tasks.some(({ status }) => status === "in_progress") ? "in_progress" : "pending"
            }
          />
          <span className="flex-none font-medium">Tasks {count}</span>
          {plan.current && (
            <span className="min-w-0 flex-1 truncate text-fg-subtle">· {plan.current}</span>
          )}
          <span className="ml-auto flex-none">{chevron}</span>
        </button>
      ) : (
        <div className="py-1.5">
          <button
            type="button"
            aria-expanded="true"
            onClick={toggle}
            className="flex h-7 w-full cursor-pointer items-center gap-2 border-0 bg-transparent p-0 text-left text-fg focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none"
          >
            <span className="min-w-0 flex-1 font-medium">Tasks</span>
            <span className="flex-none text-label text-fg-subtle tabular-nums">{count}</span>
            {chevron}
          </button>
          <ChatTaskList tasks={plan.tasks} className="mt-0.5" />
        </div>
      )}
    </section>
  );
}
