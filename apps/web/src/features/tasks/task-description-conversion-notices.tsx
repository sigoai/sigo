import { X } from "lucide-react";

import { Button } from "../../ui/button.tsx";
import {
  descriptionConversionSuccess,
  type TaskDescriptionConversions,
} from "./use-task-description-conversions.ts";

export function TaskDescriptionConversionNotices({
  taskId,
  conversion,
  canMutate,
  toastMessage,
  onShowSubTasks,
}: {
  readonly taskId: string;
  readonly conversion: TaskDescriptionConversions;
  readonly canMutate: boolean;
  readonly toastMessage: string | undefined;
  readonly onShowSubTasks: (ids: readonly string[]) => void;
}) {
  return conversion.intents
    .filter((intent) => intent.taskId === taskId)
    .map((intent) => {
      const count = intent.taskIds?.length ?? 0;
      const busy =
        intent.phase === "create" || intent.phase === "replace" || intent.phase === "undo";
      const success = descriptionConversionSuccess(count);
      if (intent.phase === "replaced" && (!intent.canUndo || toastMessage === success)) return null;
      const message = {
        create: "Creating sub-tasks from the description...",
        replace: "Replacing the selected text with Task mentions...",
        undo: "Undoing description conversion...",
        replaced: success,
        source_conflict: `${count} sub-task${count === 1 ? " was" : "s were"} created. The selected text changed before it could be replaced.`,
        rejected: intent.message ?? "Could not convert the selected text.",
      }[intent.phase];
      return (
        <div
          key={intent.id}
          role="status"
          data-slot="description-conversion-notice"
          className="flex flex-wrap items-center gap-1 rounded-inner bg-fill-regular py-1.5 pr-1.5 pl-3 text-label text-fg-muted"
        >
          <span className="min-w-0 flex-1 basis-40">{message}</span>
          {!busy && intent.taskIds && count > 0 && intent.phase !== "replaced" && (
            <Button
              size="small"
              variant="ghost"
              onClick={() => onShowSubTasks(intent.taskIds ?? [])}
            >
              Show sub-tasks
            </Button>
          )}
          {!busy && intent.canUndo && canMutate && (
            <Button size="small" variant="ghost" onClick={() => conversion.undo(intent.id)}>
              Undo
            </Button>
          )}
          {!busy && (
            <Button
              size="small"
              variant="ghost"
              iconOnly
              aria-label="Dismiss notice"
              onClick={() => conversion.dismiss(intent.id)}
            >
              <X aria-hidden="true" className="size-3.5" />
            </Button>
          )}
        </div>
      );
    });
}
