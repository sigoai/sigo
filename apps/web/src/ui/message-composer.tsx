import { ArrowUp, Mic, Plus, Square } from "lucide-react";
import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "./dropdown-menu.tsx";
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
  /** Shows the microphone button (hold to speak) only when provided. */
  onVoice?: () => void;
  disabled?: boolean;
  /** Keeps the draft editable but disables Send (for example while the Bot model is not ready). */
  sendDisabled?: boolean;
  className?: string;
};

const ROUND_BUTTON =
  "grid size-9 flex-none cursor-pointer place-items-center rounded-capsule border-0 bg-fill-regular text-fg-muted transition-colors outline-none hover:bg-fill-strong hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus disabled:cursor-not-allowed disabled:opacity-50 [&_svg]:size-4";

/**
 * Capsule message composer (ADR-0055): floating large capsule with leading "+", middle textarea, and trailing mic + solid circular send button.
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
  onVoice,
  disabled = false,
  sendDisabled = false,
  className,
}: MessageComposerProps) {
  const [internalDraft, setInternalDraft] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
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
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    send();
  }
  return (
    <div
      data-slot="message-composer"
      data-disabled={disabled || undefined}
      className={cn(
        // Single-line height is 48 with 24px radius (half height); keep 24px radius when expanding to multiple lines instead of becoming a large pill.
        "flex min-h-12 w-full items-end gap-2 rounded-bubble bg-surface-popover py-1.5 pr-1.5 pl-2.5 shadow-rest ring-[0.5px] ring-line-hair",
        className,
      )}
    >
      {actions ? (
        <DropdownMenu>
          <DropdownMenuTrigger
            aria-label="Message actions"
            disabled={disabled}
            className={ROUND_BUTTON}
          >
            <Plus aria-hidden="true" />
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
          className={ROUND_BUTTON}
        >
          <Plus aria-hidden="true" />
        </button>
      ) : null}
      <label className="flex min-w-0 flex-1 self-center">
        <span className="sr-only">{label}</span>
        <textarea
          ref={input}
          rows={1}
          value={draft}
          disabled={disabled}
          onChange={(event) => updateDraft(event.target.value)}
          onKeyDown={onKeyDown}
          placeholder={placeholder}
          className="field-sizing-content max-h-40 min-h-6 flex-1 resize-none border-0 bg-transparent px-1 text-body-lg text-fg outline-none placeholder:text-fg-subtle disabled:cursor-not-allowed"
        />
      </label>
      {onVoice && (
        <button
          type="button"
          aria-label="Hold to speak"
          disabled={disabled}
          onClick={onVoice}
          className={ROUND_BUTTON}
        >
          <Mic aria-hidden="true" />
        </button>
      )}
      {onStop && !draft.trim() ? (
        <button
          type="button"
          aria-label={stopping ? "Stopping" : "Stop"}
          title="Stop the Bot's turn"
          disabled={disabled || stopping}
          onClick={onStop}
          className="grid size-8 flex-none cursor-pointer place-items-center self-center rounded-capsule border-0 bg-fill-primary text-fg-on-primary outline-none hover:bg-fill-primary/90 focus-visible:ring-2 focus-visible:ring-line-focus disabled:cursor-default"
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
            "grid size-9 flex-none cursor-pointer place-items-center rounded-capsule border-0 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:ring-offset-2 focus-visible:ring-offset-surface-popover disabled:cursor-not-allowed",
            sendDisabled
              ? "bg-fill-faint text-fg-disabled"
              : "bg-fill-primary text-fg-on-primary hover:bg-fill-primary/90 disabled:opacity-50",
          )}
        >
          <ArrowUp aria-hidden="true" className="size-4" strokeWidth={2.25} />
        </button>
      )}
    </div>
  );
}

export { MessageComposer };
export type { MessageComposerProps };
