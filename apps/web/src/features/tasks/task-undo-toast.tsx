import { cn, NoticeButton, NoticeCard } from "../../ui/index.ts";
import { isAppleTaskKeyboard } from "./task-undo-stack.ts";
import type { TaskToastNotice } from "./workspace-tasks-sync-context.tsx";

// Floating bottom-center Task toast matching DeskTaskList `undo-toast` (Decision 0124, SIGO-653).
// Renders both undoable mutation notices (`PAY-38 moved to Accepted` + `Undo Cmd+Z`) and
// non-blocking server rejection notices (`PAY-41 was deleted by Mei`, no modal dialogs).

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
  return (
    <NoticeCard
      data-slot="task-toast"
      data-toast-kind={notice.kind}
      role="status"
      text={notice.message}
      detail={notice.detail}
      onClose={onDismiss}
      className={cn(
        "pointer-events-auto absolute left-1/2 z-(--z-overlay) -translate-x-1/2",
        aboveSelection
          ? "bottom-[calc(--spacing(19)+var(--waiting-card,0rem))]"
          : "bottom-[calc(--spacing(6)+var(--waiting-card,0rem))]",
      )}
    >
      {notice.action && (
        <NoticeButton onClick={notice.action.onSelect}>{notice.action.label}</NoticeButton>
      )}
      {notice.undoable && (
        <NoticeButton
          keys={isAppleTaskKeyboard ? "\u2318Z" : "Ctrl+Z"}
          aria-keyshortcuts="Meta+Z"
          onClick={onUndo}
        >
          Undo
        </NoticeButton>
      )}
    </NoticeCard>
  );
}
