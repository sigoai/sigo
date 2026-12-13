import type {
  BotDecisionAnswer,
  BotDecisionCardView,
  ErrorDecisionPayload,
} from "@sigo/bots/contract";
import { Reply } from "lucide-react";
import type * as React from "react";

import { BTN_BASE, type InlineComposeMode } from "./bot-decision-card-shared.tsx";
import { cn } from "./lib/utils.ts";

export interface DecisionActionsProps {
  readonly card: BotDecisionCardView;
  readonly isStale: boolean;
  readonly disabled: boolean;
  readonly hasTerminal: boolean;
  readonly turnError: ErrorDecisionPayload | undefined;
  readonly onAnswer: ((answer: BotDecisionAnswer) => void) | undefined;
  readonly onOpenTerminal: (() => void) | undefined;
  readonly onOpenModelSettings: (() => void) | undefined;
  readonly onStartReply: (() => void) | undefined;
  readonly setComposeMode: React.Dispatch<React.SetStateAction<InlineComposeMode>>;
}

/** Reply plus the card-kind actions at the bottom of an open Bot Decision card. */
export function DecisionActions({
  card,
  isStale,
  disabled,
  hasTerminal,
  turnError,
  onAnswer,
  onOpenTerminal,
  onOpenModelSettings,
  onStartReply,
  setComposeMode,
}: DecisionActionsProps) {
  function handleGuardrailApproveKeyDown(event: React.KeyboardEvent<HTMLButtonElement>) {
    // Decision 0050: Guardrail approval requires explicit click or Cmd+Enter; bare Enter never approves.
    if (event.key === "Enter") {
      event.preventDefault();
      if ((event.metaKey || event.ctrlKey) && !disabled) {
        onAnswer?.({ decision: "approve" });
      }
    }
  }

  function handleDeliveryApproveKeyDown(event: React.KeyboardEvent<HTMLButtonElement>) {
    // Decision 0050 / merge_main Guardrail: Approve merge requires explicit click or Cmd+Enter; bare Enter never approves.
    if (event.key === "Enter") {
      event.preventDefault();
      if ((event.metaKey || event.ctrlKey) && !disabled) {
        onAnswer?.({ decision: "approve_merge" });
      }
    }
  }

  return (
    <footer className="flex items-center gap-2 pt-1">
      <button
        type="button"
        disabled={disabled}
        data-slot="decision-reply-button"
        onClick={() => {
          if (onStartReply) onStartReply();
          else setComposeMode((mode) => (mode === "reply" ? null : "reply"));
        }}
        className={cn(
          BTN_BASE,
          "-ml-1.5 bg-transparent px-1.5 font-medium text-fg-muted hover:bg-fill-hover hover:text-fg disabled:text-fg-disabled",
        )}
      >
        <Reply aria-hidden="true" className="size-3.5" />
        <span>Reply</span>
      </button>

      <span className="flex-1" />

      <div className="flex items-center gap-2">
        {card.kind === "guardrail" && (
          <>
            {hasTerminal && (
              <button
                type="button"
                disabled={disabled}
                data-slot="decision-open-terminal"
                onClick={onOpenTerminal}
                className={cn(
                  BTN_BASE,
                  "bg-transparent px-1.5 font-medium text-accent hover:bg-fill-hover disabled:text-fg-disabled",
                )}
              >
                Open terminal
              </button>
            )}
            <button
              type="button"
              disabled={disabled}
              data-slot="decision-decline-button"
              onClick={() => setComposeMode((mode) => (mode === "decline" ? null : "decline"))}
              className={cn(
                BTN_BASE,
                "bg-surface-popover font-medium text-fg shadow-rest ring-1 ring-line-hair hover:bg-fill-hover disabled:text-fg-disabled",
              )}
            >
              Decline with note…
            </button>
            <button
              type="button"
              disabled={disabled}
              data-slot="decision-approve-button"
              aria-keyshortcuts="Meta+Enter"
              onKeyDown={handleGuardrailApproveKeyDown}
              onClick={() => onAnswer?.({ decision: "approve" })}
              className={cn(
                BTN_BASE,
                isStale
                  ? "bg-fill-faint text-fg-disabled"
                  : "bg-accent text-fg-on-accent hover:opacity-90",
              )}
            >
              <span>Approve</span>
              <kbd className="ml-0.5 font-sans text-caption font-normal opacity-75">⌘⏎</kbd>
            </button>
          </>
        )}

        {turnError && (
          <>
            {turnError.cause === "model" && (
              <button
                type="button"
                disabled={disabled}
                data-slot="decision-open-model-settings"
                onClick={onOpenModelSettings}
                className={cn(
                  BTN_BASE,
                  "bg-surface-popover font-medium text-fg shadow-rest ring-1 ring-line-hair hover:bg-fill-hover disabled:text-fg-disabled",
                )}
              >
                Open model settings
              </button>
            )}
            {(turnError.cause !== "model" || turnError.retryItemId === undefined) && (
              <button
                type="button"
                disabled={disabled}
                data-slot="decision-dismiss"
                onClick={() => onAnswer?.({ decision: "dismiss" })}
                className={cn(
                  BTN_BASE,
                  "bg-surface-popover font-medium text-fg shadow-rest ring-1 ring-line-hair hover:bg-fill-hover disabled:text-fg-disabled",
                )}
              >
                Dismiss
              </button>
            )}
            {turnError.retryItemId !== undefined && (
              <button
                type="button"
                disabled={disabled}
                data-slot="decision-retry"
                onClick={() => onAnswer?.({ decision: "retry" })}
                className={cn(
                  BTN_BASE,
                  isStale
                    ? "bg-fill-faint text-fg-disabled"
                    : "bg-accent text-fg-on-accent hover:opacity-90",
                )}
              >
                Retry
              </button>
            )}
          </>
        )}

        {card.kind === "error" && turnError === undefined && (
          <>
            <button
              type="button"
              disabled={disabled}
              data-slot="decision-cancel-task"
              onClick={() => onAnswer?.({ decision: "cancel_task" })}
              className={cn(
                BTN_BASE,
                "bg-transparent font-medium text-danger hover:bg-fill-hover disabled:text-fg-disabled",
              )}
            >
              Cancel task
            </button>
            <button
              type="button"
              disabled={disabled}
              data-slot="decision-retry-direction"
              onClick={() =>
                setComposeMode((mode) => (mode === "retry_direction" ? null : "retry_direction"))
              }
              className={cn(
                BTN_BASE,
                "bg-surface-popover font-medium text-fg shadow-rest ring-1 ring-line-hair hover:bg-fill-hover disabled:text-fg-disabled",
              )}
            >
              Try another approach…
            </button>
            {hasTerminal && (
              <button
                type="button"
                disabled={disabled}
                data-slot="decision-open-terminal"
                onClick={onOpenTerminal}
                className={cn(
                  BTN_BASE,
                  isStale
                    ? "bg-fill-faint text-fg-disabled"
                    : "bg-accent text-fg-on-accent hover:opacity-90",
                )}
              >
                Open terminal
              </button>
            )}
          </>
        )}

        {card.kind === "delivery" && (
          <>
            <button
              type="button"
              disabled={disabled}
              data-slot="decision-request-changes"
              onClick={() =>
                setComposeMode((mode) => (mode === "request_changes" ? null : "request_changes"))
              }
              className={cn(
                BTN_BASE,
                "bg-surface-popover font-medium text-fg shadow-rest ring-1 ring-line-hair hover:bg-fill-hover disabled:text-fg-disabled",
              )}
            >
              Request changes…
            </button>
            <button
              type="button"
              disabled={disabled}
              data-slot="decision-approve-merge"
              aria-keyshortcuts="Meta+Enter"
              onKeyDown={handleDeliveryApproveKeyDown}
              onClick={() => onAnswer?.({ decision: "approve_merge" })}
              className={cn(
                BTN_BASE,
                isStale
                  ? "bg-fill-faint text-fg-disabled"
                  : "bg-accent text-fg-on-accent hover:opacity-90",
              )}
            >
              <span>Approve merge</span>
              <kbd className="ml-0.5 font-sans text-caption font-normal opacity-75">⌘⏎</kbd>
            </button>
          </>
        )}

        {card.kind === "setting" && (
          <>
            <button
              type="button"
              disabled={disabled}
              onClick={() => onAnswer?.({ decision: "later" })}
              className={cn(
                BTN_BASE,
                "bg-surface-popover font-medium text-fg shadow-rest ring-1 ring-line-hair hover:bg-fill-hover disabled:text-fg-disabled",
              )}
            >
              {card.payload.secondaryLabel ?? "Later"}
            </button>
            <button
              type="button"
              disabled={disabled}
              onClick={() => onAnswer?.({ decision: "confirm" })}
              className={cn(
                BTN_BASE,
                isStale
                  ? "bg-fill-faint text-fg-disabled"
                  : "bg-accent text-fg-on-accent hover:opacity-90",
              )}
            >
              {card.payload.primaryLabel}
            </button>
          </>
        )}
      </div>
    </footer>
  );
}
