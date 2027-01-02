import type { TaskAssignee, TaskPriority } from "@sigo/tasks/contract";
import { useEffect, useRef, useState } from "react";

export interface NewTaskSubmitPayload {
  readonly title: string;
  readonly description: string;
  readonly statusId: string;
  readonly priority: TaskPriority;
  readonly assignee: TaskAssignee;
  readonly dueDate: string | null;
  readonly projectId?: string | null | undefined;
  readonly outcomeId?: string | null | undefined;
  readonly parentTaskId?: string | undefined;
  readonly labelIds?: readonly string[] | undefined;
  readonly restoreLabelIds?: readonly string[] | undefined;
}

export type NewTaskSubmit = (
  payload: NewTaskSubmitPayload,
  signal?: AbortSignal,
) => void | Promise<boolean>;

/** Only a Task with a description has an asynchronous local write before creation. */
export function useTaskSubmission(onCreate: NewTaskSubmit) {
  const pending = useRef<AbortController | null>(null);
  const [status, setStatus] = useState<"idle" | "saving" | "failed">("idle");
  useEffect(() => () => pending.current?.abort(), []);

  function submit(draft: NewTaskSubmitPayload, onCreated: () => void) {
    if (pending.current) return;
    const controller = new AbortController();
    const result = draft.description.trim() ? onCreate(draft, controller.signal) : onCreate(draft);
    if (!result) {
      setStatus("idle");
      onCreated();
      return;
    }
    pending.current = controller;
    setStatus("saving");
    function finish(saved: boolean) {
      if (controller.signal.aborted) return;
      pending.current = null;
      setStatus(saved ? "idle" : "failed");
      if (saved) onCreated();
    }
    void result.then(finish, () => finish(false));
  }

  return { submit, saving: status === "saving", failed: status === "failed" };
}
