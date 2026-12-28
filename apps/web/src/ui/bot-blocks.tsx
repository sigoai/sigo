import type { LocalTaskRow } from "@sigo/bots/contract";
import { ArrowUp } from "lucide-react";
import { useState } from "react";

import { AgentMark } from "./agent-mark.tsx";
import { cn } from "./lib/utils.ts";
import { StatusDot } from "./status-badge.tsx";

/** More would push the words of the Bot off the screen. */
const SHOWN = 5;

const ROW =
  "flex w-full cursor-pointer items-center gap-3 border-0 bg-transparent text-left text-fg outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:ring-inset";

const LINE = "border-t-[0.5px] border-solid border-line-hair";

/**
 * The Tasks that a Bot gave out, in the text of its conversation (BotBlocks board, decision 0220): whoever works is one
 * row, a mark, a name, one plain sentence about now, and the sign of the sidebar. A press opens the Task.
 */
export function LocalTaskRows({
  tasks,
  onOpen,
}: {
  readonly tasks: readonly LocalTaskRow[];
  readonly onOpen: (taskId: string) => void;
}) {
  const [all, setAll] = useState(false);
  const shown = all ? tasks : tasks.slice(0, SHOWN);
  return (
    <section
      aria-label="Tasks"
      data-slot="bot-task-rows"
      className="w-full overflow-hidden rounded-panel bg-surface-pane ring-[0.5px] ring-line ring-inset"
    >
      {shown.map(({ id, title, line, sign, agent }, index) => (
        <button
          key={id}
          type="button"
          data-task-row={id}
          onClick={() => onOpen(id)}
          className={cn(ROW, "min-h-14.5 py-2 pr-4 pl-3.5", index > 0 && LINE)}
        >
          <span aria-hidden="true" className="grid w-5.5 flex-none place-items-center">
            {agent ? (
              <AgentMark agent={agent} fallback="agent" className="size-5.5" aria-hidden="true" />
            ) : (
              <NobodyMark className="size-3" />
            )}
          </span>
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-body-xl leading-5.5 font-medium">{title}</span>
            {/* Parts the title from the line where the name of the row is read out. */}
            {line && " "}
            {line && (
              <span
                className={cn(
                  "truncate text-body leading-4.5",
                  sign === "needs" ? "text-fg" : "text-fg-muted",
                )}
              >
                {line}
              </span>
            )}
          </span>
          <TaskSign sign={sign} />
        </button>
      ))}
      {shown.length < tasks.length && (
        <button
          type="button"
          onClick={() => setAll(true)}
          className={cn(ROW, LINE, "min-h-10 px-3.5 text-body text-fg-muted")}
        >
          {`Show all ${tasks.length}`}
        </button>
      )}
    </section>
  );
}

/** Red needs the owner, the moving dots work, and what stands still has none. The words of the row say the same. */
export function TaskSign({ sign }: { readonly sign: LocalTaskRow["sign"] }) {
  if (sign === "needs")
    return <StatusDot status="attention" variant="dot" className="size-1.75 flex-none" />;
  if (sign === "working") return <StatusDot status="active" spin />;
  return null;
}

/** Nobody has the Task yet, so there is no mark of an agent to show. */
export function NobodyMark({ className }: { readonly className: string }) {
  return (
    <span
      className={cn(
        "box-border rounded-capsule border-[1.5px] border-solid border-line-control",
        className,
      )}
    />
  );
}

/** What to ask a Bot first. A press picks the words (DeskBotNew board, `step=firstMessage`). */
export function BotIdeas({
  ideas,
  onPick,
}: {
  readonly ideas: readonly string[];
  readonly onPick: (idea: string) => void;
}) {
  return (
    <div
      role="group"
      aria-label="Ideas"
      className="w-full overflow-hidden rounded-panel ring-[0.5px] ring-line ring-inset"
    >
      {ideas.map((idea, index) => (
        <button
          key={idea}
          type="button"
          data-slot="bot-idea"
          onClick={() => onPick(idea)}
          className={cn(ROW, "min-h-12 px-4 py-2 text-body-lg", index > 0 && LINE)}
        >
          <span className="min-w-0 flex-1">{idea}</span>
          <ArrowUp aria-hidden="true" className="size-3.5 flex-none text-fg-subtle" />
        </button>
      ))}
    </div>
  );
}
