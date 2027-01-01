import { MESSAGE_ACTIONS, type MessageAction, type MessageLook } from "@sigo/bots/contract";
import type { ReactNode } from "react";

import { cn } from "./lib/utils.ts";

/**
 * What the owner wrote to a Bot, and what became of it (BotMessage board, design decision 0272). A filled bubble is with
 * the Bot and an outlined one is not yet. One line under it says what is in the way, and nothing while all goes well.
 */
export function BotMessage({
  look: { filled, line },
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
  return (
    <div className="flex w-full min-w-0 flex-col items-end gap-1">
      {children && (
        <div
          {...bubble}
          data-with-bot={filled}
          className={cn(
            "box-border flex max-w-[min(100%,--spacing(140))] flex-col gap-1 rounded-bubble px-4 py-2.5 text-body-xl wrap-anywhere whitespace-pre-wrap text-fg",
            filled ? "bg-fill-regular" : "ring-1 ring-line-control ring-inset",
          )}
        >
          {children}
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
              {line.actions.map((action) => (
                <button
                  key={action}
                  type="button"
                  onClick={() => onAction(action)}
                  className={cn(
                    "h-6 flex-none cursor-pointer rounded-row border-0 bg-transparent px-1.5 text-body font-medium whitespace-nowrap outline-none hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus",
                    action === "edit" || action === "cancel" ? "text-fg-muted" : "text-fg",
                  )}
                >
                  {MESSAGE_ACTIONS[action]}
                </button>
              ))}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
