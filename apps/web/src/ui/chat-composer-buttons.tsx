import { ArrowUp, AtSign, ImagePlus, Plus, Square } from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "./dropdown-menu.tsx";
import { COMPOSER_PLUS_CLASS, COMPOSER_SLOT_CLASS } from "./lib/composer-look.ts";
import { cn } from "./lib/utils.ts";
import { Spinner } from "./spinner.tsx";

/** The `+` at the start of the composer row: attach an image, or reference a file; each item is left out when its callback is missing. */
function ComposerPlusMenu({
  onAttachImage,
  imagesRefused,
  onMentionFile,
  onCloseAutoFocus,
}: {
  onAttachImage?: (() => void) | undefined;
  /** Why this agent takes no images: Attach image shows greyed out with it. */
  imagesRefused?: string | undefined;
  onMentionFile?: (() => void) | undefined;
  onCloseAutoFocus: (event: Event) => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-label="Add image or file" className={COMPOSER_PLUS_CLASS}>
        <Plus aria-hidden="true" className="size-4" strokeWidth={1.6} />
      </DropdownMenuTrigger>
      {/* Back to the draft, so typing goes on after a choice. */}
      <DropdownMenuContent align="start" side="top" onCloseAutoFocus={onCloseAutoFocus}>
        {onAttachImage && !imagesRefused && (
          <DropdownMenuItem onSelect={onAttachImage}>
            <ImagePlus aria-hidden="true" />
            Attach image…
          </DropdownMenuItem>
        )}
        {imagesRefused && (
          <DropdownMenuItem disabled className="items-start">
            <ImagePlus aria-hidden="true" />
            <span className="flex flex-col">
              Attach image…
              <span className="text-caption text-fg-subtle">{imagesRefused}</span>
            </span>
          </DropdownMenuItem>
        )}
        {onMentionFile && (
          <DropdownMenuItem onSelect={onMentionFile}>
            <AtSign aria-hidden="true" />
            Reference a file
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** While the agent works, an empty draft has nothing to send: the slot stops the turn instead (0108). */
function ComposerStopButton({ stopping, onClick }: { stopping: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={stopping ? "Stopping" : "Stop"}
      title="Stop the agent's turn"
      disabled={stopping}
      onClick={onClick}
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
  );
}

function ComposerSendButton({
  disabled,
  muted,
  onClick,
}: {
  disabled: boolean;
  /** Greyed out: nothing to send, or sending is refused. */
  muted: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label="Send"
      title="Send (⏎) · New line (⇧⏎)"
      disabled={disabled}
      onClick={onClick}
      className={cn(
        COMPOSER_SLOT_CLASS,
        muted
          ? "cursor-default bg-fill-regular text-fg-muted"
          : "cursor-pointer bg-fill-primary text-fg-on-primary hover:bg-fill-primary/90",
      )}
    >
      <ArrowUp aria-hidden="true" className="size-3.5" strokeWidth={1.9} />
    </button>
  );
}

export { ComposerPlusMenu, ComposerSendButton, ComposerStopButton };
