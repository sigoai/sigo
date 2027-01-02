import { ChevronLeft, ChevronRight, X } from "lucide-react";
import type { KeyboardEvent } from "react";

import { Dialog, DialogClose, DialogContent, DialogTitle } from "../../ui/index.ts";

const BUTTON_CLASS =
  "grid size-7 flex-none cursor-pointer place-items-center rounded-capsule border-0 bg-transparent p-0 text-fg-muted outline-none hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus";

/**
 * The pictures and recordings of one result over the window, one at a time (DeskTaskDetail board, `review-picture`).
 * The tile that is shown draws itself in `onStage`, because it has the file already.
 */
export function TaskResultViewer({
  name,
  position,
  total,
  onStage,
  onStep,
  onClose,
  onClosed,
}: {
  /** Undefined while it is closed. */
  readonly name: string | undefined;
  readonly position: number;
  readonly total: number;
  readonly onStage: (stage: HTMLElement | null) => void;
  readonly onStep: (by: 1 | -1) => void;
  readonly onClose: () => void;
  /** It has left the page, and the focus has to go somewhere. */
  readonly onClosed: () => void;
}) {
  function onKeyDown(event: KeyboardEvent) {
    const by = { ArrowLeft: -1, ArrowRight: 1 } as const;
    const step = by[event.key as keyof typeof by];
    // In a recording that has the focus they seek.
    if (step === undefined || total < 2 || event.target instanceof HTMLMediaElement) return;
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    event.preventDefault();
    onStep(step);
  }
  return (
    <Dialog open={name !== undefined} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        onKeyDown={onKeyDown}
        // The dialog itself, so that no button looks chosen and the arrow keys work at once.
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onClosed();
        }}
        // A press beside the picture is a press on the page behind it.
        onClick={({ target, currentTarget }) => {
          if (target === currentTarget || target === currentTarget.firstElementChild) onClose();
        }}
        className="inset-0 flex h-full max-w-none flex-col items-center gap-3 rounded-none bg-transparent px-6 py-6 shadow-none sm:top-0 sm:left-0 sm:w-full sm:max-w-none sm:translate-x-0 sm:translate-y-0 sm:rounded-none md:px-21"
      >
        <div
          ref={onStage}
          className="flex min-h-0 w-full max-w-270 flex-1 items-center justify-center"
        />
        <div className="flex h-11 max-w-full flex-none items-center gap-1 rounded-capsule bg-surface-popover pr-2 pl-4 text-body shadow-composer">
          <DialogTitle className="m-0 min-w-0 truncate text-body leading-5 font-medium">
            {name}
          </DialogTitle>
          {total > 1 && (
            <>
              <span
                aria-live="polite"
                className="px-2 text-label whitespace-nowrap text-fg-subtle tabular-nums"
              >
                {position} / {total}
              </span>
              <button
                type="button"
                aria-label="Previous file"
                aria-keyshortcuts="ArrowLeft"
                title="Previous file"
                onClick={() => onStep(-1)}
                className={BUTTON_CLASS}
              >
                <ChevronLeft aria-hidden="true" className="size-3.5" />
              </button>
              <button
                type="button"
                aria-label="Next file"
                aria-keyshortcuts="ArrowRight"
                title="Next file"
                onClick={() => onStep(1)}
                className={BUTTON_CLASS}
              >
                <ChevronRight aria-hidden="true" className="size-3.5" />
              </button>
            </>
          )}
          <DialogClose aria-label="Close" title="Close (Esc)" className={BUTTON_CLASS}>
            <X aria-hidden="true" className="size-3.5" />
          </DialogClose>
        </div>
      </DialogContent>
    </Dialog>
  );
}
