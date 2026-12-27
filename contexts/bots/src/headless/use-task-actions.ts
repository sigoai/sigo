import { DOMAIN_CODES, isDaemonRpcError } from "@sigo/daemon-protocol";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";

import { cancelLocalTask, editLocalTask } from "../client.ts";
import {
  withChecklist,
  type LocalTask,
  type LocalTaskList,
  type TaskWordsView,
} from "../contract.ts";
import { botMutationPolicy, type BotActionTarget } from "./bot-actions.ts";
import { botMutationScope } from "./bot-cache.ts";
import { botQueryKeys } from "./bot-query-options.ts";
import { useClickId } from "./use-click-id.ts";

const TASK_TIMEOUT_MS = 25_000;
const NOTHING_LISTED: LocalTaskList = { tasks: [], proposals: [] };

/** What a person wrote in the fields of a Task. */
export interface TaskWords {
  /** The version of the Task that the words were written from. */
  readonly version: number;
  readonly title: string;
  readonly about: string;
  readonly checks: readonly string[];
}

/** What became of `Save`: `conflict` when the Task was changed after the version of the words. */
export type SaveTaskResult = "saved" | "conflict" | "failed";

export type SaveTaskWords = (words: TaskWords) => Promise<SaveTaskResult>;

export interface TaskActions {
  readonly save: (task: LocalTask, words: TaskWords) => Promise<SaveTaskResult>;
  readonly cancel: (
    task: LocalTask,
    then: { readonly onDone?: () => void; readonly onError: () => void },
  ) => void;
  /** Puts what the computer answered on screen before the Tasks are read again. */
  readonly show: (task: LocalTask) => void;
}

/** What a person can do to a Task of a Bot, wherever it is shown. */
export function useTaskActions(
  target: BotActionTarget,
  botId: string,
  newOperationId: () => string,
): TaskActions {
  const client = useQueryClient();
  const { environmentKey, rpc } = target;
  const tasksKey = botQueryKeys.localTasks(environmentKey, botId);
  const current = botMutationScope(client, environmentKey);
  const click = useClickId(newOperationId);

  const signal = () => target.mutationSignal?.(TASK_TIMEOUT_MS);
  const refresh = () => {
    if (current()) void client.invalidateQueries({ queryKey: tasksKey, exact: true });
  };
  const show = (task: LocalTask) => {
    if (!current()) return;
    client.setQueryData<LocalTaskList>(tasksKey, ({ tasks, proposals } = NOTHING_LISTED) => ({
      proposals,
      tasks: tasks.some(({ id }) => id === task.id)
        ? tasks.map((other) => (other.id === task.id ? task : other))
        : [task, ...tasks],
    }));
  };
  const cancel = useMutation({
    ...botMutationPolicy,
    mutationFn: ({ id }: LocalTask) =>
      cancelLocalTask(rpc, { taskId: id, operationId: click.of(`cancel:${id}`) }, signal()),
    onSuccess(task) {
      click.settle();
      show(task);
    },
    onSettled: refresh,
  });
  return {
    show,
    async save({ id }, { about, checks, title, version }) {
      try {
        const description = withChecklist(about, checks);
        const request = { taskId: id, requirementsVersion: version, title, description };
        show(await editLocalTask(rpc, request, signal()));
        return "saved";
      } catch (error) {
        refresh();
        return isDaemonRpcError(error) && error.domainCode === DOMAIN_CODES.VERSION_CONFLICT
          ? "conflict"
          : "failed";
      }
    },
    cancel: (task, { onDone, onError }) =>
      cancel.mutate(task, { onSuccess: () => onDone?.(), onError }),
  };
}

export interface TaskDraft {
  readonly title: string;
  readonly setTitle: (text: string) => void;
  readonly about: string;
  readonly setAbout: (text: string) => void;
  readonly checks: readonly { readonly id: number; readonly text: string }[];
  readonly setCheck: (id: number, text: string) => void;
  readonly removeCheck: (id: number) => void;
  readonly addCheck: () => void;
  readonly saving: boolean;
  readonly canSave: boolean;
  /** Why the last `save` changed nothing, in words. The text stays. */
  readonly problem: string | undefined;
  /** The Task was changed meanwhile: `save` replaces that, and leaving shows it. */
  readonly conflict: boolean;
  readonly save: () => Promise<void>;
}

const PROBLEM = {
  conflict: "This Task was changed somewhere else meanwhile. Your text is still here.",
  failed: "Not saved. Your text is still here, so you can try again.",
} as const;

const oneLine = (text: string) => text.replaceAll("\n", " ");

/** The words of a Task while a person edits them. */
export function useTaskDraft(
  view: TaskWordsView,
  onSave: SaveTaskWords,
  onDone: () => void,
): TaskDraft {
  const nextId = useRef(view.checks.length);
  const [openedAt] = useState(view.version);
  const [title, setTitle] = useState(view.title);
  const [about, setAbout] = useState(view.about);
  const [checks, setChecks] = useState<TaskDraft["checks"]>(() =>
    view.checks.map((text, id) => ({ id, text })),
  );
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<keyof typeof PROBLEM>();
  const canSave = view.offline === undefined && !saving && title.trim() !== "";
  return {
    title,
    setTitle: (text) => setTitle(oneLine(text)),
    about,
    setAbout,
    checks,
    setCheck: (id, text) =>
      setChecks((lines) =>
        lines.map((line) => (line.id === id ? { id, text: oneLine(text) } : line)),
      ),
    removeCheck: (id) => setChecks((lines) => lines.filter((line) => line.id !== id)),
    addCheck() {
      const id = nextId.current++;
      setChecks((lines) => [...lines, { id, text: "" }]);
    },
    saving,
    canSave,
    problem: problem && PROBLEM[problem],
    conflict: problem === "conflict",
    async save() {
      if (!canSave) return;
      // `Save mine` was pressed with the other words known, so it may replace them.
      const version = problem === "conflict" ? view.version : openedAt;
      setSaving(true);
      const result = await onSave({
        version,
        title,
        about,
        checks: checks.map(({ text }) => text),
      });
      setSaving(false);
      if (result === "saved") onDone();
      else setProblem(result);
    },
  };
}
