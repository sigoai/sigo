import { SyncUpgradeRequiredError } from "@sigo/sync-client";
import { UPDATE_OUTCOME_MUTATION, updateOutcomeInputSchema } from "@sigo/workspaces/contract";
import { useCallback, useRef, useState, type RefCallback } from "react";

import { Button, Textarea, cn } from "../../../ui/index.ts";
import { isTaskComposingKey } from "../../tasks/task-undo-stack.ts";
import { useWorkspaceTasksSession } from "../../tasks/workspace-tasks-sync-context.tsx";

export function ProjectTextField({
  value,
  label,
  onCommit,
  canMutate,
  onInitialFocus,
  editButton,
}: {
  editButton?: RefCallback<HTMLButtonElement>;
  value: string;
  label: "Project name" | "Goal";
  onCommit: (value: string) => boolean;
  canMutate: boolean;
  onInitialFocus?: (() => void) | undefined;
}) {
  const [draft, setDraft] = useState<{ original: string; value: string } | null>(
    onInitialFocus ? { original: value, value } : null,
  );
  const initialFocus = useRef(onInitialFocus);
  const restoreFocus = useRef(false);
  const focusField = useCallback((node: HTMLTextAreaElement | null) => {
    if (!node) return;
    node.focus();
    if (initialFocus.current) {
      node.select();
      initialFocus.current();
      initialFocus.current = undefined;
    }
  }, []);
  const isName = label === "Project name";
  const placeholder = isName ? "Project name" : "Add a goal";
  if (!canMutate) return value;

  function commit() {
    if (!draft) return;
    const next = draft.value.trim();
    if (next !== draft.original && next !== value && !onCommit(next)) return;
    setDraft(null);
  }

  if (draft) {
    return (
      <Textarea
        aria-label={label}
        value={draft.value}
        placeholder={placeholder}
        rows={1}
        className="leading-inherit min-h-7 resize-none rounded-inner bg-fill-faint px-1 py-0 text-inherit ring-2 ring-line-focus"
        ref={focusField}
        onChange={(event) => setDraft({ ...draft, value: event.target.value })}
        onBlur={commit}
        onKeyDown={(event) => {
          if (isTaskComposingKey(event)) return;
          if (event.key === "Enter" || event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            restoreFocus.current = true;
            if (event.key === "Escape") setDraft(null);
            else commit();
          }
        }}
      />
    );
  }
  return (
    <button
      type="button"
      ref={(button) => {
        editButton?.(button);
        if (!button || !restoreFocus.current) return;
        restoreFocus.current = false;
        button.focus();
      }}
      aria-label={`Edit ${label}: ${value || placeholder}`}
      className={cn(
        "min-h-7 max-w-full cursor-text rounded-inner text-left wrap-anywhere hover:bg-fill-faint focus-visible:ring-2 focus-visible:ring-line-focus",
        !value && "text-fg-muted",
      )}
      onClick={() => setDraft({ original: value, value })}
    >
      {value || placeholder}
    </button>
  );
}

export function ProjectReopenNote({
  actions,
}: {
  actions: ReturnType<typeof import("./use-project-outcomes.ts").useProjectOutcomes>;
}) {
  const { showInfoToast } = useWorkspaceTasksSession();
  const { note } = actions;
  if (!note) return null;
  return (
    <ProjectDraft
      key={note.id}
      label="What is missing?"
      noteDraft={actions.noteDraft}
      onCancel={actions.dismissNote}
      onSave={(value, onQueued) => {
        const input = { projectId: note.projectId, id: note.id, note: value };
        if (!updateOutcomeInputSchema.safeParse(input).success) {
          showInfoToast("Keep the note to 300 characters.");
          return;
        }
        return actions.send({ type: UPDATE_OUTCOME_MUTATION, input }, () => {
          onQueued();
          actions.dismissNote();
        })?.confirmed;
      }}
    />
  );
}

export function ProjectDraft({
  label,
  initial = "",
  noteDraft,
  onSave,
  onCancel,
}: {
  label: "Outcome" | "Task title" | "What is missing?" | "What was decided?";
  initial?: string;
  noteDraft?: { value: string; change: (value: string) => void };
  onSave: (value: string, onQueued: () => void) => Promise<unknown> | undefined;
  onCancel: () => void;
}) {
  const { showInfoToast } = useWorkspaceTasksSession();
  const [saving, setSaving] = useState(false);
  const submitting = useRef(false);
  const [localDraft, setLocalDraft] = useState(initial);
  const draft = noteDraft?.value ?? localDraft;
  const setDraft = noteDraft?.change ?? setLocalDraft;
  const focusField = useCallback((node: HTMLTextAreaElement | null) => node?.focus(), []);
  const note = label === "What is missing?";
  const decision = label === "What was decided?";
  const submit = () => {
    if (submitting.current || !draft.trim()) return;
    submitting.current = true;
    setSaving(true);
    let queued = false;
    const confirmed = onSave(draft.trim(), () => {
      queued = true;
      submitting.current = false;
      setSaving(false);
    });
    if (!confirmed) {
      submitting.current = false;
      setSaving(false);
      return;
    }
    void confirmed.catch((reason: unknown) => {
      // The sync session reports Service refusals after the write reaches the outbox.
      if (queued) return;
      submitting.current = false;
      setSaving(false);
      showInfoToast(
        reason instanceof SyncUpgradeRequiredError
          ? "Update Sigo before saving this change."
          : "Sigo could not save this change on this device. Try again.",
      );
    });
  };
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <Textarea
        aria-label={label}
        value={draft}
        readOnly={saving}
        rows={1}
        ref={focusField}
        placeholder={
          note || decision ? undefined : label === "Outcome" ? "What should be true?" : "Task title"
        }
        className={cn(
          "min-h-9 resize-none rounded-inner bg-fill-faint py-1.5 ring-2 ring-line-focus",
          decision
            ? "min-h-14 rounded-row text-body"
            : label === "Outcome"
              ? "text-title font-semibold"
              : "text-body-lg",
        )}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (isTaskComposingKey(event)) return;
          if (event.key === "Escape" || event.key === "Enter") {
            event.preventDefault();
            event.stopPropagation();
            if (event.key === "Escape" && !saving) onCancel();
            else submit();
          }
        }}
      />
      <div className="flex justify-end gap-1.5">
        <Button size="small" variant="ghost" onClick={onCancel} disabled={saving}>
          Cancel
        </Button>
        <Button size="small" onClick={submit} disabled={saving || !draft.trim()}>
          {note ? "Add note" : initial ? "Save" : "Add"}
        </Button>
      </div>
    </div>
  );
}
