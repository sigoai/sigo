import { createProjectOptimistically } from "@sigo/workspaces/client";
import { createProjectInputSchema, type WorkspaceProject } from "@sigo/workspaces/contract";
import { ArrowUp, ChevronLeft } from "lucide-react";
import { useCallback, useRef, useState } from "react";

import { Button, Textarea } from "../../../ui/index.ts";
import { isTaskComposingKey } from "../../tasks/task-undo-stack.ts";
import { useWorkspaceTasksSession } from "../../tasks/workspace-tasks-sync-context.tsx";
import { useProjectLifecycleActions } from "./workspace-projects.ts";

function projectName(goal: string) {
  const sentence = goal.split(/[.!?](?=\s|$)|[。！？]/u, 1)[0]?.trim() || goal;
  if (sentence.length <= 120) return sentence;
  let name = "";
  for (const { segment } of new Intl.Segmenter().segment(sentence)) {
    if (name.length + segment.length > 120) break;
    name += segment;
  }
  return name.trimEnd() || Array.from(sentence).slice(0, 60).join("");
}

function projectIcon(goal: string) {
  if (/\b(card|payments?|checkout)\b|支付|收款|银行卡/iu.test(goal)) return "card";
  if (/\b(security|privacy|safe|secure)\b|安全|隐私/iu.test(goal)) return "shield";
  if (/\b(web|website|browser)\b|网页|网站|浏览器/iu.test(goal)) return "globe";
  if (/\b(fast|faster|speed|latency)\b|加速|延迟/iu.test(goal)) return "bolt";
  return "flag";
}

export function NewProject({
  onClose,
  onCreate,
}: {
  onClose: () => void;
  onCreate: (project: WorkspaceProject) => void;
}) {
  const { currentAccountId, session, canMutate } = useWorkspaceTasksSession();
  const { recordProjectCreation } = useProjectLifecycleActions();
  const [goal, setGoal] = useState("");
  const [error, setError] = useState("");
  const field = useRef<HTMLTextAreaElement>(null);
  const submitted = useRef(false);
  const focusField = useCallback((node: HTMLTextAreaElement | null) => {
    field.current = node;
    node?.focus();
  }, []);

  function submit() {
    if (!canMutate || submitted.current) return;
    const summary = goal.trim();
    const parsed = createProjectInputSchema.safeParse({
      id: crypto.randomUUID(),
      name: projectName(summary),
      summary,
      icon: projectIcon(summary),
      color: "tile-2",
    });
    if (!summary || !parsed.success) {
      setError(
        summary
          ? "Keep the goal on one line with up to 300 characters."
          : "Write what should be true when the Project is done.",
      );
      field.current?.focus();
      return;
    }
    submitted.current = true;
    const handle = createProjectOptimistically(session, parsed.data, currentAccountId);
    void handle.confirmed.catch(() => undefined);
    recordProjectCreation(handle.mutationId, handle.project);
    onCreate(handle.project);
  }

  return (
    <section
      aria-label="New Project"
      className="flex min-h-0 flex-1 flex-col text-fg"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || isTaskComposingKey(event)) return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
    >
      <header className="flex h-11 shrink-0 items-center px-3">
        <Button variant="ghost" size="small" onClick={onClose} className="text-body text-fg-muted">
          <ChevronLeft aria-hidden="true" className="size-3.5" /> All Projects
        </Button>
      </header>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 sm:px-8">
        <form
          className="m-auto flex w-full max-w-160 flex-col items-center pt-4 pb-24"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <h1 id="project-question" className="m-0 text-center text-headline font-semibold">
            What should be true when it is done?
          </h1>
          <p id="project-help" className="mt-2 mb-6 text-center text-body-lg text-fg-muted">
            The Project starts with this. You make its Tasks, or a Bot of yours plans them later.
          </p>
          <div className="bg-surface-float w-full rounded-panel shadow-composer focus-within:shadow-composer-focus">
            <Textarea
              ref={focusField}
              aria-labelledby="project-question"
              aria-describedby={error ? "project-help project-error" : "project-help"}
              aria-invalid={Boolean(error)}
              aria-required="true"
              rows={2}
              value={goal}
              className="block min-h-18 resize-none border-0 bg-transparent px-4.5 pt-4 pb-2 text-body-xl"
              onChange={(event) => {
                setGoal(event.target.value);
                setError("");
              }}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || isTaskComposingKey(event)) return;
                event.preventDefault();
                submit();
              }}
            />
            <div className="flex items-center justify-end gap-2 p-2">
              {error && (
                <p
                  id="project-error"
                  role="alert"
                  className="m-0 flex-1 px-2 text-body text-danger"
                >
                  {error}
                </p>
              )}
              <Button
                type="submit"
                variant="primary"
                iconOnly
                aria-label="Create Project"
                title="Create Project"
                className="size-8"
              >
                <ArrowUp aria-hidden="true" />
              </Button>
            </div>
          </div>
        </form>
      </div>
    </section>
  );
}
