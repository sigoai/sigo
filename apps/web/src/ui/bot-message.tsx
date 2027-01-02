import { MESSAGE_ACTIONS, type MessageAction, type MessageLook } from "@sigo/bots/contract";
import { useEffect, useRef, type ReactNode, type Ref } from "react";

import { cn } from "./lib/utils.ts";

const NO_ACTIONS: readonly MessageAction[] = [];

/**
 * What the owner wrote to a Bot, and what became of it (BotMessage board, design decision 0277). A filled bubble is with
 * the Bot and an outlined one is not yet. One line under it says what is in the way, and nothing while all goes well.
 */
export function BotMessage({
  look: { filled, line, change = NO_ACTIONS, editing, canceled },
  onAction,
  bubble,
  children,
}: {
  readonly look: MessageLook;
  readonly onAction: (action: MessageAction) => void;
  /** Attributes of the bubble. */
  readonly bubble?: Readonly<Record<`data-${string}`, string | undefined>>;
  /** The words. Without any, only the line stands here. */
  readonly children?: ReactNode;
}) {
  const undo = useRef<HTMLButtonElement>(null);
  const wasCanceled = useRef(canceled);
  useEffect(() => {
    // `Cancel` went with the message, and left the keyboard nowhere.
    if (canceled && !wasCanceled.current && document.activeElement === document.body)
      undo.current?.focus();
    wasCanceled.current = canceled;
  }, [canceled]);
  return (
    <div className="group flex w-full min-w-0 flex-col items-end gap-1">
      {children && !canceled && (
        <div className="flex max-w-full items-center justify-end gap-1.5">
          {!line && change.length > 0 && (
            <span
              data-slot="bot-message-beside"
              className="flex flex-none items-center opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100"
            >
              <Actions actions={change} onAction={onAction} />
            </span>
          )}
          {!line && !filled && (
            <span className="sr-only">{editing ? "You are editing this" : "Waits"}</span>
          )}
          <div
            {...bubble}
            data-with-bot={filled}
            className={cn(
              "box-border flex max-w-[min(100%,--spacing(140))] min-w-0 flex-col gap-1 rounded-bubble px-4 py-2.5 text-body-xl wrap-anywhere whitespace-pre-wrap text-fg",
              filled ? "bg-fill-regular" : "ring-1 ring-line-control ring-inset",
              editing && "opacity-45",
            )}
          >
            {children}
          </div>
        </div>
      )}
      {line && (
        <div
          role="status"
          data-slot="bot-message-line"
          className="flex max-w-full flex-wrap items-center justify-end gap-x-1.5 pr-1.5 text-right text-body text-fg-muted"
        >
          <span className="text-pretty">
            {line.problem && <span className="text-danger">{line.problem} </span>}
            {line.text}
          </span>
          {line.actions.length > 0 && (
            <span className="-mr-1.5 flex items-center">
              <Actions actions={line.actions} onAction={onAction} undo={undo} />
            </span>
          )}
        </div>
      )}
    </div>
  );
}

function Actions({
  actions,
  onAction,
  undo,
}: {
  readonly actions: readonly MessageAction[];
  readonly onAction: (action: MessageAction) => void;
  readonly undo?: Ref<HTMLButtonElement>;
}) {
  return actions.map((action) => (
    <button
      key={action}
      type="button"
      ref={action === "undo" ? undo : undefined}
      onClick={() => onAction(action)}
      className={cn(
        "h-6 flex-none cursor-pointer rounded-row border-0 bg-transparent px-1.5 text-body font-medium whitespace-nowrap outline-none hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus",
        action === "edit" || action === "cancel" ? "text-fg-muted" : "text-fg",
      )}
    >
      {MESSAGE_ACTIONS[action]}
    </button>
  ));
}
