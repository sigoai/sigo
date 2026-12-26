import { ArrowUp, Plus, Square } from "lucide-react";
import { useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";

import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "./dropdown-menu.tsx";
import {
  COMPOSER_BOX_CLASS,
  COMPOSER_FIELD_CLASS,
  COMPOSER_PLUS_CLASS,
  COMPOSER_SLOT_CLASS,
  COMPOSER_TEXT_CLASS,
} from "./lib/composer-look.ts";
import { isComposingKey } from "./lib/composing-key.ts";
import { cn } from "./lib/utils.ts";
import { Spinner } from "./spinner.tsx";

type MessageComposerProps = {
  /** Visually hidden label read by screen readers (e.g., "Message Iris"). */
  label: string;
  placeholder?: string;
  /** Optional controlled draft value (uncontrolled when omitted). */
  value?: string;
  /** Called on every draft change when used in controlled mode. */
  onValueChange?: (next: string) => void;
  /** Sends the trimmed draft; blank drafts are ignored. */
  onSend: (text: string) => void;
  onStop?: (() => void) | undefined;
  stopping?: boolean;
  /** Shows the leading "+" button (add attachment) only when provided. */
  onAttach?: () => void;
  /** Menu items for the leading "+" button, in place of a direct attachment action. */
  actions?: ReactNode;
  disabled?: boolean;
  /** Keeps the draft editable but disables Send (for example while the Bot model is not ready). */
  sendDisabled?: boolean;
  className?: string;
  /** The text field, for a caller that gives it the keyboard. */
  inputRef?: RefObject<HTMLTextAreaElement | null> | undefined;
};

/**
 * Bot chat composer (DeskBotChat board, ADR-0055): the session Chat composer's one-row box (decision 0119) with a ghost
 * "+", the textarea, and a solid circular Send.
 * Enter sends, Shift+Enter inserts a newline; Enter during IME composition only confirms the candidate and does not send.
 */
function MessageComposer({
  label,
  placeholder,
  value,
  onValueChange,
  onSend,
  onStop,
  stopping = false,
  onAttach,
  actions,
  disabled = false,
  sendDisabled = false,
  className,
  inputRef,
}: MessageComposerProps) {
  const [internalDraft, setInternalDraft] = useState("");
  const ownRef = useRef<HTMLTextAreaElement>(null);
  const input = inputRef ?? ownRef;
  const isControlled = value !== undefined;
  const draft = isControlled ? value : internalDraft;
  function updateDraft(next: string) {
    if (!isControlled) setInternalDraft(next);
    onValueChange?.(next);
  }
  function send() {
    const text = draft.trim();
    if (!text || disabled || sendDisabled) return;
    onSend(text);
    updateDraft("");
  }
  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== "Enter" || event.shiftKey || isComposingKey(event)) return;
    event.preventDefault();
    send();
  }
  return (
    <div
      data-slot="message-composer"
      data-disabled={disabled || undefined}
      className={cn(
        // `+` and Send stay on the draft's last line as it grows.
        "flex w-full items-end gap-1",
        COMPOSER_BOX_CLASS,
        className,
      )}
    >
      {actions ? (
        <DropdownMenu>
          <DropdownMenuTrigger
            aria-label="Message actions"
            disabled={disabled}
            className={COMPOSER_PLUS_CLASS}
          >
            <Plus aria-hidden="true" className="size-4" strokeWidth={1.5} />
          </DropdownMenuTrigger>
          <DropdownMenuContent
            side="top"
            align="start"
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              input.current?.focus();
            }}
          >
            {actions}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : onAttach ? (
        <button
          type="button"
          aria-label="Add attachment"
          disabled={disabled}
          onClick={onAttach}
          className={COMPOSER_PLUS_CLASS}
        >
          <Plus aria-hidden="true" className="size-4" strokeWidth={1.5} />
        </button>
      ) : null}
      <label className={COMPOSER_FIELD_CLASS}>
        <span className="sr-only">{label}</span>
        <textarea
          ref={input}
          rows={1}
          value={draft}
          disabled={disabled}
          onChange={(event) => updateDraft(event.target.value)}
          onKeyDown={onKeyDown}
          placeholder={placeholder}
          className={COMPOSER_TEXT_CLASS}
        />
      </label>
      {onStop && !draft.trim() ? (
        <button
          type="button"
          aria-label={stopping ? "Stopping" : "Stop"}
          title="Stop the Bot's turn"
          disabled={disabled || stopping}
          onClick={onStop}
          className={cn(
            COMPOSER_SLOT_CLASS,
            "cursor-pointer bg-fill-primary text-fg-on-primary hover:bg-fill-primary/90 disabled:cursor-default",
          )}
        >
          {stopping ? (
            <Spinner className="size-3.5" />
          ) : (
            <Square aria-hidden="true" className="size-3" fill="currentColor" strokeWidth={0} />
          )}
        </button>
      ) : (
        <button
          type="button"
          aria-label="Send"
          disabled={disabled || sendDisabled}
          onClick={send}
          className={cn(
            COMPOSER_SLOT_CLASS,
            "cursor-pointer disabled:cursor-not-allowed",
            sendDisabled
              ? "bg-fill-faint text-fg-subtle"
              : "bg-fill-primary text-fg-on-primary hover:bg-fill-primary/90 disabled:opacity-50",
          )}
        >
          <ArrowUp aria-hidden="true" className="size-4" strokeWidth={1.9} />
        </button>
      )}
    </div>
  );
}

export { MessageComposer };
export type { MessageComposerProps };
