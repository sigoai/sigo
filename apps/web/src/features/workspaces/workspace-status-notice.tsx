import { X } from "lucide-react";

import { Button, cn } from "../../ui/index.ts";
import { isAppleTaskKeyboard } from "../tasks/index.ts";

export interface WorkspaceStatusNotice {
  readonly title: string;
  readonly detail?: string | undefined;
  readonly operationId?: string | undefined;
  readonly undo?: (() => void) | undefined;
}

export function WorkspaceStatusNoticeToast({
  notice,
  onUndo,
  onDismiss,
}: {
  readonly notice: WorkspaceStatusNotice;
  readonly onUndo: () => void;
  readonly onDismiss: () => void;
}) {
  const undoable = notice.undo !== undefined;
  return (
    <div
      data-slot="workspace-status-notice"
      className="absolute bottom-6 left-1/2 z-(--z-overlay) flex w-max max-w-[calc(100%-2rem)] -translate-x-1/2 items-center gap-3 rounded-card bg-surface-popover py-2 pr-2 pl-4 text-body text-fg-on-popover shadow-overlay ring-1 ring-line-overlay"
    >
      <div className="min-w-0">
        <div
          role={undoable ? "status" : "alert"}
          className={cn("truncate font-medium", !undoable && "text-danger")}
        >
          {notice.title}
        </div>
        {notice.detail && <div className="text-caption text-fg-muted">{notice.detail}</div>}
      </div>
      {undoable && (
        <button
          type="button"
          aria-keyshortcuts="Meta+Z"
          onClick={onUndo}
          className="bg-surface-popover inline-flex h-7 flex-none cursor-pointer items-center gap-1.5 rounded-capsule border-0 px-3 text-label font-semibold text-fg shadow-rest ring-1 ring-line-hair outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus"
        >
          <span>Undo</span>
          <kbd className="font-sans text-caption font-normal text-fg-subtle">
            {isAppleTaskKeyboard ? "\u2318Z" : "Ctrl+Z"}
          </kbd>
        </button>
      )}
      <Button
        type="button"
        variant="ghost"
        size="small"
        iconOnly
        aria-label="Dismiss notice"
        className="size-6.5 flex-none rounded-capsule text-fg-subtle hover:text-fg"
        onClick={onDismiss}
      >
        <X aria-hidden="true" className="size-3" />
      </Button>
    </div>
  );
}
