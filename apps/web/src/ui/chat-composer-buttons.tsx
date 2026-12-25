import { ArrowUp, AtSign, ImagePlus, Plus } from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "./dropdown-menu.tsx";
import { COMPOSER_SLOT_CLASS } from "./lib/composer-look.ts";
import { cn } from "./lib/utils.ts";

/** The `+` at the start of the message field; an answer and an agent's own screen take only words. */
export function ComposerPlusMenu({
  disabled,
  onAttachImage,
  onMentionFile,
  onCloseAutoFocus,
}: {
  readonly disabled: boolean;
  readonly onAttachImage: () => void;
  readonly onMentionFile: (() => void) | undefined;
  readonly onCloseAutoFocus: (event: Event) => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        disabled={disabled}
        aria-label="Add image or file"
        className="my-px grid size-7.5 flex-none cursor-pointer place-items-center rounded-capsule border-0 bg-transparent p-0 text-fg-muted outline-none hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus disabled:cursor-default disabled:opacity-50 data-[state=open]:bg-fill-regular data-[state=open]:text-fg"
      >
        <Plus aria-hidden="true" className="size-4" strokeWidth={1.8} />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        aria-label="Add to the message"
        align="start"
        side="top"
        sideOffset={14}
        alignOffset={-8}
        // Back to the field, so typing goes on after a choice.
        onCloseAutoFocus={onCloseAutoFocus}
        className="w-56"
      >
        <DropdownMenuItem onSelect={onAttachImage}>
          <ImagePlus aria-hidden="true" strokeWidth={1.5} />
          Add image…
        </DropdownMenuItem>
        {onMentionFile && (
          <DropdownMenuItem onSelect={onMentionFile}>
            <AtSign aria-hidden="true" strokeWidth={1.5} />
            Add file
            <DropdownMenuShortcut aria-hidden="true">@</DropdownMenuShortcut>
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function ComposerStopButton({
  agentName,
  disabled,
  onClick,
}: {
  readonly agentName: string;
  readonly disabled: boolean;
  readonly onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={`Stop ${agentName}`}
      title="Stop (esc)"
      disabled={disabled}
      onClick={onClick}
      className={cn(
        COMPOSER_SLOT_CLASS,
        "cursor-pointer bg-fill-regular text-fg hover:bg-fill-strong disabled:cursor-default disabled:opacity-50",
      )}
    >
      <span aria-hidden="true" className="size-2.5 rounded-tile bg-current" />
    </button>
  );
}

export function ComposerSendButton({
  answers,
  disabled,
  onClick,
}: {
  /** How many answers it sends, for a question that takes several; 0 for anything else. */
  readonly answers: number;
  readonly disabled: boolean;
  readonly onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={answers > 0 ? `Send ${answers} ${answers === 1 ? "answer" : "answers"}` : "Send"}
      title="Send (⏎)"
      disabled={disabled}
      onClick={onClick}
      className={cn(
        COMPOSER_SLOT_CLASS,
        disabled
          ? "cursor-default bg-fill-regular text-fg-muted"
          : "cursor-pointer bg-fill-primary text-fg-on-primary hover:bg-fill-primary/90",
        answers > 0 &&
          "flex w-auto items-center gap-1.5 pr-2.5 pl-3.5 text-body font-medium tabular-nums",
      )}
    >
      {answers > 0 && `Send ${answers}`}
      <ArrowUp aria-hidden="true" className="size-3.5" strokeWidth={2} />
    </button>
  );
}
