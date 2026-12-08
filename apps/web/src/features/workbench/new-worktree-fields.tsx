import { useId } from "react";

import { Button, Input, Label } from "../../ui/index.ts";
import type { TerminalTarget, WorktreeDraft } from "./new-terminal.ts";

// "or New worktree, giving this task its own branch" under "Where" in the New terminal dialog (DeskNewTerminal board, ADR-0008).
// Expanding shows name and branch fields (branch defaults to name when blank), branching from the selected worktree's HEAD;
// directory layout is decided by the Environment and only described here. Hidden when the selected target has no repository (home directory).

export function NewWorktreeFields({
  target,
  draft,
  onDraft,
}: {
  target: TerminalTarget | undefined;
  /** undefined when not creating a worktree (shows the toggle link only). */
  draft: WorktreeDraft | undefined;
  onDraft: (draft: WorktreeDraft | undefined) => void;
}) {
  const ids = { name: useId(), branch: useId() };
  if (!target?.worktree) return null;
  const from = `${target.worktreeName ?? ""}${target.branch ? ` (${target.branch})` : ""}`;

  if (!draft)
    return (
      <span className="text-body-sm text-fg-subtle">
        or{" "}
        <button
          type="button"
          className="cursor-pointer text-accent underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none"
          onClick={() => onDraft({ name: "", branch: "" })}
        >
          New worktree
        </button>
        , giving this task its own branch
      </span>
    );

  return (
    <div
      role="group"
      aria-label="New worktree"
      className="flex flex-col gap-2 rounded-card border border-line-input bg-surface-card p-2.5"
    >
      <div className="grid grid-cols-2 gap-2">
        <div className="flex min-w-0 flex-col gap-1">
          <Label htmlFor={ids.name} className="text-label text-fg-subtle">
            Worktree name
          </Label>
          <Input
            id={ids.name}
            value={draft.name}
            autoFocus
            maxLength={32}
            placeholder="e.g. sigo-23"
            spellCheck={false}
            autoComplete="off"
            className="font-mono"
            onChange={(event) => onDraft({ ...draft, name: event.currentTarget.value })}
          />
        </div>
        <div className="flex min-w-0 flex-col gap-1">
          <Label htmlFor={ids.branch} className="text-label text-fg-subtle">
            Branch
          </Label>
          <Input
            id={ids.branch}
            value={draft.branch}
            maxLength={255}
            placeholder={draft.name.trim() || "Same as name if blank"}
            spellCheck={false}
            autoComplete="off"
            className="font-mono"
            onChange={(event) => onDraft({ ...draft, branch: event.currentTarget.value })}
          />
        </div>
      </div>
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-label text-fg-subtle">
          Creates from HEAD of {from} in the sibling .worktrees directory
        </span>
        <Button type="button" variant="ghost" size="small" onClick={() => onDraft(undefined)}>
          Don&apos;t create
        </Button>
      </div>
    </div>
  );
}
