import { Check } from "lucide-react";

import { cn, Switch } from "../../ui/index.ts";
import { isAppleTaskKeyboard } from "./task-undo-stack.ts";

export function NewTaskDialogFooter({
  justCreatedTitle,
  saveFailed,
  draftRestored,
  createMore,
  canSubmit,
  isSubTask,
  onDiscard,
  onSubmit,
  onCreateMoreChange,
}: {
  readonly justCreatedTitle: string | null;
  readonly saveFailed: boolean;
  readonly draftRestored: boolean;
  readonly createMore: boolean;
  readonly canSubmit: boolean;
  readonly isSubTask: boolean;
  readonly onDiscard: () => void;
  readonly onSubmit: () => void;
  readonly onCreateMoreChange: (checked: boolean) => void;
}) {
  const submitKeyHint = isAppleTaskKeyboard ? "\u2318\u21B5" : "Ctrl\u21B5";
  return (
    <div className="flex items-center gap-2 border-t border-line-hair px-4 py-2.5 pb-3.5">
      {saveFailed ? (
        <span role="alert" className="text-label text-danger">
          Could not save the description. Try again.
        </span>
      ) : justCreatedTitle !== null ? (
        <span
          role="status"
          className="inline-flex min-w-0 items-center gap-1.5 text-label text-fg-muted"
        >
          <Check aria-hidden="true" className="size-3 flex-none text-status-done" />
          <span className="truncate">Created {justCreatedTitle}</span>
        </span>
      ) : draftRestored ? (
        <div className="flex items-center gap-1.5">
          <span className="text-label text-fg-subtle">Draft restored</span>
          <button
            type="button"
            onClick={onDiscard}
            className="h-6.5 cursor-pointer rounded-capsule border-0 bg-transparent px-2.5 text-label font-medium text-fg-muted outline-none hover:bg-fill-regular hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
          >
            Discard
          </button>
        </div>
      ) : null}

      <span className="flex-1" />

      <label className="mr-1.5 inline-flex cursor-pointer items-center gap-2 text-label text-fg-muted select-none">
        <Switch
          size="sm"
          aria-label="Create more"
          checked={createMore}
          onCheckedChange={onCreateMoreChange}
        />
        <span>Create more</span>
      </label>

      <button
        type="button"
        disabled={!canSubmit}
        onClick={onSubmit}
        className={cn(
          "inline-flex h-8.5 items-center gap-2 rounded-capsule border-0 px-4 text-body font-semibold outline-none focus-visible:ring-2 focus-visible:ring-line-focus",
          canSubmit
            ? "cursor-pointer bg-fill-primary text-fg-on-primary hover:opacity-90"
            : "cursor-default bg-fill-regular text-fg-disabled",
        )}
      >
        <span>{isSubTask ? "Create sub-task" : "Create Task"}</span>
        <kbd className="font-sans text-caption opacity-70">{submitKeyHint}</kbd>
      </button>
    </div>
  );
}
