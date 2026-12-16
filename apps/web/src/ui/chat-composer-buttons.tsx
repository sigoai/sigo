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

/**
 * The `+` menu wears the look of the composer's own `@` and `/` menus, not the app's dropdown (decision 0151): 224 wide
 * on `radius-card` with a hairline, 32px rows, a 15px icon in fg-muted and 14px words in fg, the pointed row in
 * `fill-selected`.
 */
const PLUS_MENU_CLASS = "w-56 rounded-card border-0 p-1 shadow-overlay ring-[0.5px] ring-line-hair";
const PLUS_ITEM_CLASS =
  "h-8 gap-2 rounded-row px-2 py-0 font-normal text-fg focus:bg-fill-selected focus:text-fg";
const PLUS_ICON_CLASS = "size-3.75 text-fg-muted";

/** The `+` at the start of the composer row: attach an image, or reference a file; each item is left out when its callback is missing. */
function ComposerPlusMenu({
  onAttachImage,
  imagesRefused,
  onMentionFile,
  onCloseAutoFocus,
  defaultOpen,
}: {
  onAttachImage?: (() => void) | undefined;
  /** Why this agent takes no images: Attach image shows greyed out with it. */
  imagesRefused?: string | undefined;
  onMentionFile?: (() => void) | undefined;
  onCloseAutoFocus: (event: Event) => void;
  defaultOpen?: boolean | undefined;
}) {
  return (
    // Drawn open (Gallery), it stays non-modal like the Gallery's other open menus, so the page keeps focus.
    <DropdownMenu {...(defaultOpen && { defaultOpen, modal: false })}>
      <DropdownMenuTrigger aria-label="Add image or file" className={COMPOSER_PLUS_CLASS}>
        <Plus aria-hidden="true" className="size-4" strokeWidth={1.6} />
      </DropdownMenuTrigger>
      {/* Back to the draft, so typing goes on after a choice. */}
      <DropdownMenuContent
        align="start"
        side="top"
        sideOffset={2}
        alignOffset={4}
        onCloseAutoFocus={onCloseAutoFocus}
        className={PLUS_MENU_CLASS}
      >
        {onAttachImage && !imagesRefused && (
          <DropdownMenuItem onSelect={onAttachImage} className={PLUS_ITEM_CLASS}>
            <ImagePlus aria-hidden="true" strokeWidth={1.5} className={PLUS_ICON_CLASS} />
            Attach image…
          </DropdownMenuItem>
        )}
        {imagesRefused && (
          <DropdownMenuItem disabled className={cn(PLUS_ITEM_CLASS, "h-auto items-start py-1.5")}>
            <ImagePlus
              aria-hidden="true"
              strokeWidth={1.5}
              className={cn(PLUS_ICON_CLASS, "mt-0.5")}
            />
            <span className="flex flex-col">
              Attach image…
              <span className="text-caption text-fg-subtle">{imagesRefused}</span>
            </span>
          </DropdownMenuItem>
        )}
        {onMentionFile && (
          <DropdownMenuItem onSelect={onMentionFile} className={PLUS_ITEM_CLASS}>
            <AtSign aria-hidden="true" strokeWidth={1.5} className={PLUS_ICON_CLASS} />
            <span className="flex-1">Reference a file</span>
            {/* Typing @ in the draft does the same */}
            <span aria-hidden="true" className="font-mono text-caption text-fg-subtle">
              @
            </span>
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
          ? "cursor-default bg-fill-faint text-fg-subtle"
          : "cursor-pointer bg-fill-primary text-fg-on-primary hover:bg-fill-primary/90",
      )}
    >
      <ArrowUp aria-hidden="true" className="size-3.5" strokeWidth={1.9} />
    </button>
  );
}

export { ComposerPlusMenu, ComposerSendButton, ComposerStopButton };
