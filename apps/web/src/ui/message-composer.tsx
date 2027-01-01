import { PICTURE_TYPES } from "@sigo/bots/client";
import { File as FileIcon, ImagePlus, Plus, X } from "lucide-react";
import { useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";

import { ComposerSendButton, ComposerStopButton } from "./chat-composer-buttons.tsx";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "./dropdown-menu.tsx";
import {
  COMPOSER_BOX_CLASS,
  COMPOSER_FIELD_CLASS,
  COMPOSER_PLUS_CLASS,
  COMPOSER_TEXT_CLASS,
} from "./lib/composer-look.ts";
import { isComposingKey } from "./lib/composing-key.ts";
import { thinScrollPointer } from "./lib/thin-scroll.ts";
import { transferFiles } from "./lib/transfer-files.ts";
import { cn } from "./lib/utils.ts";

/** Images and files that go with the words. */
type MessageImages = {
  /** They stand above the field. */
  tray: ReactNode;
  /** There is one to send, so Send works without words. */
  some: boolean;
  /** Send was pressed, and the message waits for them: its words stay as they are until it goes. */
  waiting: boolean;
  /** Pasted or picked; returns whether there was anything. `folder`: one was left out. */
  onAdd: (files: readonly File[], folder?: boolean) => boolean;
};

type MessageComposerProps = {
  /** Who reads the message; it names the field and the stop button. */
  name: string;
  /** What waits above the field in the same card (decision 0225). */
  top?: ReactNode;
  /** What the words are for when that is not above: one line, with a cross that gives the field back. */
  about?: { text: string; clear: string; onClear: () => void } | undefined;
  /** Plain words above the field about what the next message does, such as that it brings an archived conversation back. */
  note?: string | undefined;
  /** What can be done about it, right after the words. */
  noteAction?: { label: string; run: () => void } | undefined;
  /** Answers ticked above; Send takes them along, also without a word. */
  ticked?: number;
  placeholder?: string | undefined;
  /** Optional controlled draft value (uncontrolled when omitted). */
  value?: string;
  /** Called on every draft change when used in controlled mode. */
  onValueChange?: (next: string) => void;
  /**
   * Sends the trimmed draft; a blank one only together with ticked answers or images. `waits`: the words stay in the
   * field, and the caller takes them out when they go.
   */
  onSend: (text: string) => void | "waits";
  onStop?: (() => void) | undefined;
  stopping?: boolean;
  images?: MessageImages | undefined;
  /** More items for the menu of the leading "+", which is there only when it has something to offer. */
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
  noteAction,
  ticked = 0,
  placeholder,
  value,
  onValueChange,
  onSend,
  onStop,
  stopping = false,
  images,
  actions,
  disabled = false,
  sendDisabled = false,
  className,
  inputRef,
}: MessageComposerProps) {
  const [internalDraft, setInternalDraft] = useState("");
  const ownRef = useRef<HTMLTextAreaElement>(null);
  const imagePicker = useRef<HTMLInputElement>(null);
  const filePicker = useRef<HTMLInputElement>(null);
  const input = inputRef ?? ownRef;
  const isControlled = value !== undefined;
  const draft = isControlled ? value : internalDraft;
  const waiting = images?.waiting === true;
  const off = disabled || sendDisabled || waiting;
  /** Without words there is nothing to send. */
  const nothingElse = ticked === 0 && !images?.some;
  function updateDraft(next: string) {
    if (!isControlled) setInternalDraft(next);
    onValueChange?.(next);
  }
  function send() {
    const text = draft.trim();
    if ((!text && nothingElse) || off) return;
    if (onSend(text) !== "waits") updateDraft("");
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
          {noteAction && (
            <button
              type="button"
              onClick={noteAction.run}
              className="-my-1 h-6 cursor-pointer rounded-row border-0 bg-transparent px-1.5 text-label font-medium text-fg outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus"
            >
              {noteAction.label}
            </button>
          )}
        </p>
      )}
      {images?.tray}
      {/* `+` and Send stay on the draft's last line as it grows. */}
      <div className="flex flex-none items-end gap-1 p-2">
        {(actions || images) && (
          <DropdownMenu>
            <DropdownMenuTrigger
              aria-label="Message actions"
              disabled={disabled || waiting}
              className={COMPOSER_PLUS_CLASS}
            >
              <Plus aria-hidden="true" className="size-4" strokeWidth={1.5} />
            </DropdownMenuTrigger>
            <DropdownMenuContent
              side="top"
              align="start"
              sideOffset={14}
              alignOffset={-8}
              className="min-w-56"
              onCloseAutoFocus={(event) => {
                event.preventDefault();
                input.current?.focus();
              }}
            >
              {images && (
                <>
                  <DropdownMenuItem onSelect={() => imagePicker.current?.click()}>
                    <ImagePlus aria-hidden="true" strokeWidth={1.5} />
                    Add image…
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => filePicker.current?.click()}>
                    <FileIcon aria-hidden="true" strokeWidth={1.5} />
                    Add file…
                  </DropdownMenuItem>
                </>
              )}
              {images && actions && <DropdownMenuSeparator />}
              {actions}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {images && (
          <>
            <FilePicker ref={imagePicker} accept={PICTURE_TYPES.join(",")} onPick={images.onAdd} />
            <FilePicker ref={filePicker} onPick={images.onAdd} />
          </>
        )}
        <label className={COMPOSER_FIELD_CLASS}>
          <span className="sr-only">{`Message ${name}`}</span>
          <textarea
            ref={input}
            rows={1}
            value={draft}
            disabled={disabled}
            readOnly={waiting}
            onPaste={(event) => {
              if (waiting || !images) return;
              const { files, folder } = transferFiles(event.clipboardData);
              if (images.onAdd(files, folder)) event.preventDefault();
            }}
            onChange={(event) => updateDraft(event.target.value)}
            onKeyDown={onKeyDown}
            placeholder={placeholder ?? `Message ${name}`}
            {...thinScrollPointer}
            className={cn("thin-scroll", COMPOSER_TEXT_CLASS)}
          />
        </label>
        {onStop && blank && nothingElse ? (
          <ComposerStopButton agentName={name} disabled={disabled || stopping} onClick={onStop} />
        ) : (
          <ComposerSendButton
            answers={ticked > 0 ? ticked + (blank ? 0 : 1) : 0}
            disabled={off || (blank && nothingElse)}
            onClick={send}
          />
        )}
      </div>
    </div>
  );
}

/** Opens the panel of the system when it is clicked. Without `accept` it offers every file. */
function FilePicker({
  ref,
  accept,
  onPick,
}: {
  ref: RefObject<HTMLInputElement | null>;
  accept?: string;
  onPick: (files: readonly File[]) => void;
}) {
  return (
    <input
      ref={ref}
      type="file"
      accept={accept}
      multiple
      hidden
      onChange={({ target }) => {
        onPick([...(target.files ?? [])]);
        target.value = "";
      }}
    />
  );
}

export { MessageComposer };
export type { MessageComposerProps, MessageImages };
