import { Plus, X } from "lucide-react";
import { useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";

import { ComposerSendButton, ComposerStopButton } from "./chat-composer-buttons.tsx";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "./dropdown-menu.tsx";
import {
  COMPOSER_BOX_CLASS,
  COMPOSER_FIELD_CLASS,
  COMPOSER_PLUS_CLASS,
  COMPOSER_TEXT_CLASS,
} from "./lib/composer-look.ts";
import { isComposingKey } from "./lib/composing-key.ts";
import { thinScrollPointer } from "./lib/thin-scroll.ts";
import { cn } from "./lib/utils.ts";

type MessageComposerProps = {
  /** Who reads the message; it names the field and the stop button. */
  name: string;
  /** What waits above the field in the same card (decision 0225). */
  top?: ReactNode;
  /** What the words are for when that is not above: one line, with a cross that gives the field back. */
  about?: { text: string; clear: string; onClear: () => void } | undefined;
  /** Plain words above the field about what the next message does, such as that it brings an archived conversation back. */
  note?: string | undefined;
  /** Answers ticked above; Send takes them along, also without a word. */
  ticked?: number;
  placeholder?: string | undefined;
  /** Optional controlled draft value (uncontrolled when omitted). */
  value?: string;
  /** Called on every draft change when used in controlled mode. */
  onValueChange?: (next: string) => void;
  /** Sends the trimmed draft; a blank one only together with ticked answers. */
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
 * The bottom of a Bot's chat (DeskBotChat board, decision 0225): one card with what waits on top and the message field
 * as its last row, as in the session Chat. Enter sends, Shift+Enter inserts a newline; Enter during IME composition only
 * confirms the candidate and does not send.
 */
function MessageComposer({
  name,
  top,
  about,
  note,
  ticked = 0,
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
    if ((!text && ticked === 0) || disabled || sendDisabled) return;
    onSend(text);
    updateDraft("");
  }
  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== "Enter" || event.shiftKey || isComposingKey(event)) return;
    event.preventDefault();
    send();
  }
  const blank = draft.trim() === "";
  return (
    <div
      data-slot="message-composer"
      data-disabled={disabled || undefined}
      className={cn(
        "flex min-h-0 w-full flex-col overflow-hidden",
        COMPOSER_BOX_CLASS,
        top || about ? "shadow-composer-focus" : "shadow-composer",
        className,
      )}
    >
      {top && (
        <>
          <div {...thinScrollPointer} className="thin-scroll flex min-h-0 flex-col overflow-y-auto">
            {top}
          </div>
          <div aria-hidden="true" className="mx-4.5 h-px flex-none bg-line-hair" />
        </>
      )}
      {about && (
        <div className="flex flex-none items-center gap-1 pt-2 pr-2.5 pl-4.5 text-label text-fg-muted">
          <span className="min-w-0 truncate">{about.text}</span>
          <button
            type="button"
            aria-label={about.clear}
            onClick={about.onClear}
            className="grid size-6 flex-none cursor-pointer place-items-center rounded-inner border-0 bg-transparent p-0 text-fg-muted hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none"
          >
            <X aria-hidden="true" className="size-3" strokeWidth={2} />
          </button>
        </div>
      )}
      {note && (
        <p
          data-slot="message-composer-note"
          className="m-0 flex-none px-4.5 pt-2.5 text-label text-fg-muted"
        >
          {note}
        </p>
      )}
      {/* `+` and Send stay on the draft's last line as it grows. */}
      <div className="flex flex-none items-end gap-1 p-2">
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
          <span className="sr-only">{`Message ${name}`}</span>
          <textarea
            ref={input}
            rows={1}
            value={draft}
            disabled={disabled}
            onChange={(event) => updateDraft(event.target.value)}
            onKeyDown={onKeyDown}
            placeholder={placeholder ?? `Message ${name}`}
            {...thinScrollPointer}
            className={cn("thin-scroll", COMPOSER_TEXT_CLASS)}
          />
        </label>
        {onStop && blank && ticked === 0 ? (
          <ComposerStopButton agentName={name} disabled={disabled || stopping} onClick={onStop} />
        ) : (
          <ComposerSendButton
            answers={ticked > 0 ? ticked + (blank ? 0 : 1) : 0}
            disabled={disabled || sendDisabled || (blank && ticked === 0)}
            onClick={send}
          />
        )}
      </div>
    </div>
  );
}

export { MessageComposer };
export type { MessageComposerProps };
