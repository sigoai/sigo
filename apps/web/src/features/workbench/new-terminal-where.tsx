import type { DialogComputer, TerminalTarget, WorktreeDraft } from "./new-terminal.ts";
import { NewWorktreeFields } from "./new-worktree-fields.tsx";
import { TargetPicker } from "./terminal-target-picker.tsx";

// Target section of the New terminal dialog: Computer/Space/worktree picker plus the worktree draft fields.

export function NewTerminalWhere({
  labelledBy,
  computers,
  targets,
  target,
  draft,
  onChoose,
  onDraft,
}: {
  labelledBy: string;
  computers: readonly DialogComputer[];
  targets: readonly TerminalTarget[];
  target: TerminalTarget | undefined;
  draft: WorktreeDraft | undefined;
  onChoose: (key: string) => void;
  onDraft: (draft: WorktreeDraft | undefined) => void;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <span id={labelledBy} className="text-label font-medium text-fg-muted">
        Where
      </span>
      <TargetPicker
        labelledBy={labelledBy}
        computer={target?.computer ?? computers[0]?.name ?? "This computer"}
        targets={targets}
        target={target}
        onChoose={onChoose}
      />
      <NewWorktreeFields target={target} draft={draft} onDraft={onDraft} />
    </div>
  );
}
