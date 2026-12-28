import { X } from "lucide-react";

import { cn } from "../../ui/index.ts";
import { isAppleTaskKeyboard } from "./task-undo-stack.ts";
import type { TaskToastNotice } from "./workspace-tasks-sync-context.tsx";

// Floating bottom-center Task toast matching DeskTaskList `undo-toast` (Decision 0124, SIGO-653).
// Renders both undoable mutation notices (`PAY-38 moved to Accepted` + `Undo Cmd+Z`) and
// non-blocking server rejection notices (`PAY-41 was deleted by Mei`, no modal dialogs).

const toastButtonClassName =
  "inline-flex h-7 flex-none cursor-pointer items-center gap-1.5 rounded-capsule border-0 bg-surface-popover px-3 text-label font-semibold text-fg shadow-rest ring-1 ring-line-hair outline-none hover:bg-fill-regular focus-visible:ring-2 focus-visible:ring-line-focus";

export function TaskUndoToast({
  notice,
  onUndo,
  onDismiss,
  aboveSelection = false,
}: {
  readonly notice: TaskToastNotice;
  readonly aboveSelection?: boolean;
  readonly onUndo: () => void;
  readonly onDismiss: () => void;
}) {
  const undoKeyHint = isAppleTaskKeyboard ? "\u2318Z" : "Ctrl+Z";

  return (
    <div
      role="status"
      aria-live="polite"
      data-slot="task-toast"
      data-toast-kind={notice.kind}
      className={cn(
        "pointer-events-auto absolute left-1/2 z-(--z-overlay) flex max-w-[calc(100%-2rem)] -translate-x-1/2 items-center gap-3 rounded-card bg-surface-popover py-2 pr-2 pl-4 text-body text-fg-on-popover shadow-overlay ring-1 ring-line-overlay",
        aboveSelection
          ? "bottom-[calc(--spacing(19)+var(--waiting-card,0rem))]"
          : "bottom-[calc(--spacing(6)+var(--waiting-card,0rem))]",
        notice.kind === "rejected" && "ring-danger/40",
      )}
    >
      <div className="min-w-0">
        <div
          className={cn(
            "font-medium",
            !notice.detail && !notice.action && "truncate",
            notice.kind === "rejected" && "text-danger",
          )}
        >
          {notice.message}
        </div>
        {notice.detail && <div className="text-label text-fg-muted">{notice.detail}</div>}
      </div>
      {notice.action && (
        <button type="button" onClick={notice.action.onSelect} className={toastButtonClassName}>
          {notice.action.label}
        </button>
      )}
      {notice.undoable && (
        <button
          type="button"
          aria-keyshortcuts="Meta+Z"
          onClick={onUndo}
          className={toastButtonClassName}
        >
          <span>Undo</span>
          <kbd className="font-sans text-caption font-normal text-fg-subtle">{undoKeyHint}</kbd>
        </button>
      )}
      <button
        type="button"
        aria-label="Dismiss notice"
        onClick={onDismiss}
        className="grid size-6.5 flex-none cursor-pointer place-items-center rounded-capsule border-0 bg-transparent text-fg-subtle outline-none hover:bg-fill-regular hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
      >
        <X aria-hidden="true" className="size-3" />
      </button>
    </div>
  );
}
