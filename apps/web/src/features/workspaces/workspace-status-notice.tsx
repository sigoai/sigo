import { NoticeButton, NoticeCard } from "../../ui/index.ts";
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
    <NoticeCard
      data-slot="workspace-status-notice"
      role={undoable ? "status" : "alert"}
      text={notice.title}
      detail={notice.detail}
      onClose={onDismiss}
      className="absolute bottom-6 left-1/2 z-(--z-overlay) -translate-x-1/2"
    >
      {undoable && (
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
