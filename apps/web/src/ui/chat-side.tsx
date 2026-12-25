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
 * What goes on beside the text (ChatThread board, `plan` and `agents`): the steps of this turn, and agents in the
 * background. One line each; the one that is open shows its list.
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
          line={tasks.line}
          now={tasks.now}
          open={open === "tasks"}
          onToggle={() => toggle("tasks")}
        >
          {tasks.tasks.map((task) => (
            <li key={task.id} className="flex min-h-7 items-center gap-2 pr-2.5">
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
                  className={cn(ROW, "min-h-7 pl-0")}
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
                    className="pt-1 pr-2.5 pb-2 pl-9.5"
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
  open,
  onToggle,
  children,
}: {
  readonly line: string;
  /** What is in progress, said while the list is closed. */
  readonly now: string;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly children: React.ReactNode;
}) {
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className={cn(ROW, "min-h-8.5")}
      >
        <span className="flex-none font-medium text-fg">{line}</span>
        {now && !open && <span className="min-w-0 truncate">{now}</span>}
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
      <span className="grid w-7.5 flex-none place-items-center">
        {state === ChatWorkState.DONE ? (
          <Check aria-label="Done" className="size-3.5 text-fg-muted" strokeWidth={2.2} />
        ) : running ? (
          <span role="img" aria-label="Working" className="size-1.75 rounded-capsule bg-fg" />
        ) : (
          state === ChatWorkState.UNSPECIFIED && (
            <span
              aria-hidden="true"
              className="box-border size-1.75 rounded-capsule border-[1.5px] border-line-control"
            />
          )
        )}
      </span>
      <span className={cn("min-w-0 wrap-anywhere", running ? "text-fg" : "text-fg-muted")}>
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
