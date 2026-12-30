import { elapsed, type ChatTerminal } from "@sigo/conversations/client";
import { useElapsed } from "@sigo/conversations/headless";
import { ChatWorkState, type ChatBackground, type ChatTasks } from "@sigo/daemon-protocol";
import { Check } from "lucide-react";
import { useState } from "react";
import type * as React from "react";

import type { OpenChatFile } from "./chat-lines.tsx";
import { ChatChevron, ChatDetailBody } from "./chat-step.tsx";
import { thinScrollPointer } from "./lib/thin-scroll.ts";
import { cn } from "./lib/utils.ts";

const ROW =
  "flex w-full cursor-pointer items-center gap-2 rounded-row border-0 bg-transparent px-2.5 text-left text-body text-fg-muted hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none";

/**
 * What goes on beside the text (ChatThread board, `plan` and `agents`): the agent's plan, and agents in the
 * background (decision 0251). One line each; the one that is open shows its list.
 */
export function ChatSide({
  chat,
  tasks,
  background,
  clock,
  onOpenFile,
}: {
  readonly chat: ChatTerminal;
  readonly tasks: ChatTasks | undefined;
  readonly background: ChatBackground | undefined;
  readonly clock: number;
  readonly onOpenFile: OpenChatFile | undefined;
}) {
  const [open, setOpen] = useState<"tasks" | "background">();
  const [openItem, setOpenItem] = useState<string>();
  const toggle = (group: "tasks" | "background") => setOpen(open === group ? undefined : group);
  return (
    <section aria-label="Working" className="flex flex-col px-2 py-1">
      {tasks && (
        <SideGroup
          line="Plan"
          now={tasks.now}
          count={doneOf(tasks)}
          open={open === "tasks"}
          onToggle={() => toggle("tasks")}
        >
          {tasks.tasks.map((task) => (
            <li key={task.id} className="flex min-h-7 items-center gap-2 px-2.5">
              <SideWords {...task} clock={clock} />
            </li>
          ))}
        </SideGroup>
      )}
      {background && (
        <SideGroup
          line={background.line}
          now=""
          open={open === "background"}
          onToggle={() => toggle("background")}
        >
          {background.items.map((item) => {
            const shown = openItem === item.id;
            return (
              <li key={item.id}>
                <button
                  type="button"
                  aria-expanded={shown}
                  onClick={() => setOpenItem(shown ? undefined : item.id)}
                  className={cn(ROW, "min-h-7")}
                >
                  <SideWords {...item} clock={clock} />
                  <ChatChevron open={shown} />
                </button>
                {shown && (
                  <ChatDetailBody
                    chat={chat}
                    id={item.id}
                    version={item}
                    label="Output"
                    className="pt-1 pr-2.5 pb-2 pl-8.5"
                    onOpenFile={onOpenFile}
                  />
                )}
              </li>
            );
          })}
        </SideGroup>
      )}
    </section>
  );
}

function SideGroup({
  line,
  now,
  count,
  open,
  onToggle,
  children,
}: {
  readonly line: string;
  /** What is in progress, said in place of the name while the list is closed. */
  readonly now: string;
  /** Stands at the end of the line. */
  readonly count?: string;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly children: React.ReactNode;
}) {
  const runs = now !== "" && !open;
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className={cn(ROW, "min-h-8.5")}
      >
        {runs && (
          <span className="grid w-4 flex-none place-items-center">
            <Ring turns />
          </span>
        )}
        <span className="min-w-0 truncate font-medium text-fg">{runs ? now : line}</span>
        {count && <span className="ml-auto flex-none text-fg-subtle tabular-nums">{count}</span>}
        <ChatChevron open={open} />
      </button>
      {open && (
        <ul
          {...thinScrollPointer}
          className="thin-scroll m-0 max-h-56 list-none overflow-y-auto p-0 text-body"
        >
          {children}
        </ul>
      )}
    </>
  );
}

/** "2 of 4" */
const doneOf = ({ tasks }: ChatTasks) =>
  `${tasks.filter((task) => task.state === ChatWorkState.DONE).length} of ${tasks.length}`;

/** Empty for what waits; with a dark quarter that goes round for what is in progress. */
function Ring({ turns }: { readonly turns: boolean }) {
  return (
    <span
      {...(turns ? { role: "img", "aria-label": "Working" } : { "aria-hidden": true })}
      className={cn(
        "box-border size-3.5 flex-none rounded-capsule border-[1.5px] border-line-control",
        turns && "animate-spin border-t-fg motion-reduce:animate-none",
      )}
    />
  );
}

/** A mark for how it stands, its words, and right after them how long it runs or that it failed. */
function SideWords({
  text,
  state,
  since,
  clock,
}: {
  readonly text: string;
  readonly state: ChatWorkState;
  readonly since: number;
  readonly clock: number;
}) {
  const running = state === ChatWorkState.RUNNING;
  return (
    <>
      <span className="grid w-4 flex-none place-items-center">
        {state === ChatWorkState.DONE ? (
          <span
            role="img"
            aria-label="Done"
            className="grid size-3.5 place-items-center rounded-capsule bg-fg-subtle text-surface-popover"
          >
            <Check aria-hidden="true" className="size-2.5" strokeWidth={3.5} />
          </span>
        ) : (
          (running || state === ChatWorkState.UNSPECIFIED) && <Ring turns={running} />
        )}
      </span>
      <span
        className={cn(
          "min-w-0 wrap-anywhere text-fg-muted",
          running && "font-medium text-fg",
          state === ChatWorkState.DONE && "text-fg-subtle",
        )}
      >
        {text}
      </span>
      {running && since > 0 && (
        <span className="flex-none text-fg-subtle tabular-nums">
          <RunningTime since={since} clock={clock} />
        </span>
      )}
      {state === ChatWorkState.FAILED && <span className="flex-none text-danger">Failed</span>}
    </>
  );
}

/** How long it has run, counted here every second. */
export function RunningTime({ since, clock }: { readonly since: number; readonly clock: number }) {
  return elapsed(useElapsed(since, clock));
}
