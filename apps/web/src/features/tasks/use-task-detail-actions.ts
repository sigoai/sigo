import type { TaskRow } from "@sigo/tasks/contract";
import type { Workspace } from "@sigo/workspaces/contract";
import type { WorkspaceSyncSession } from "@sigo/workspaces/headless";
import { useEffect, useEffectEvent, useRef } from "react";

import { pageHrefOr } from "../account/page-location.ts";
import {
  buildTaskShareUrl,
  copyTextToClipboard,
  waitForConfirmedTaskNumber,
} from "./task-detail-helpers.ts";
import { TASK_RELATION_COMMANDS, type TaskParentCommandId } from "./task-move-commands.ts";
import type { TaskStep } from "./task-source-list.ts";
import {
  isAppleTaskKeyboard,
  isEditableShortcutTarget,
  isTaskComposingKey,
} from "./task-undo-stack.ts";

const MARK_AS_WINDOW_MS = 2_000;

interface UseTaskDetailActionsOptions {
  readonly task: TaskRow;
  readonly session: WorkspaceSyncSession;
  readonly workspace: Workspace;
  readonly serviceOrigin: string;
  readonly showInfoToast: (message: string) => void;
  readonly canMutate: boolean;
  readonly newTaskOpen: boolean;
  readonly menuOpen: boolean;
  readonly activePicker: string | null;
  readonly setActivePicker: (
    picker: "status" | "priority" | "assignee" | "dueDate" | "labels",
  ) => void;
  readonly openNewTask: () => void;
  readonly onOpenSubTasks: () => void;
  readonly onDeleteTask: () => void;
  readonly onSetParent: () => void;
  readonly onTaskCommand: (id: TaskParentCommandId) => void;
  /** `K` and `J`. */
  readonly onStep: (step: TaskStep) => void;
}

/**
 * Task detail copy-link/ID shortcuts and global keyboard actions (create, status, priority, assignee,
 * due date, delete), with IME and editable-target guards.
 */
export function useTaskDetailActions({
  task,
  session,
  workspace,
  serviceOrigin,
  showInfoToast,
  canMutate,
  newTaskOpen,
  menuOpen,
  activePicker,
  setActivePicker,
  openNewTask,
  onOpenSubTasks,
  onDeleteTask,
  onSetParent,
  onTaskCommand,
  onStep,
}: UseTaskDetailActionsOptions) {
  const copyAbortRef = useRef<AbortController | null>(null);
  /** When `M` was pressed: the next key says which relation. */
  const markAsAtRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      copyAbortRef.current?.abort();
      copyAbortRef.current = null;
    };
  }, [task.id]);

  function copyWithConfirmedNumber(kind: "link" | "id") {
    copyAbortRef.current?.abort();
    const controller = new AbortController();
    copyAbortRef.current = controller;

    void waitForConfirmedTaskNumber(session, task.id, controller.signal)
      .then(async (confirmed) => {
        if (controller.signal.aborted) return;
        let text: string;
        let toastText: string;
        if (kind === "id") {
          text = confirmed.identifier;
          toastText = `Copied ${confirmed.identifier}`;
        } else {
          const href = pageHrefOr("https://sigo.sh/");
          text = buildTaskShareUrl(href, workspace.address, confirmed.identifier, {
            serviceOrigin,
          });
          toastText = `Copied link to ${confirmed.identifier}`;
        }
        await copyTextToClipboard(text);
        if (!controller.signal.aborted) {
          showInfoToast(toastText);
        }
      })
      .catch(() => {
        // Ignore aborted waits when the user navigates away or starts a new copy request.
      });
  }

  const handleWindowKeyDown = useEffectEvent((event: globalThis.KeyboardEvent) => {
    if (isTaskComposingKey(event) || event.defaultPrevented) return;
    if (newTaskOpen || menuOpen || activePicker !== null) return;
    if (event.target instanceof Element && event.target.closest('[role="dialog"]')) {
      return;
    }

    const mod = event.metaKey || event.ctrlKey;
    if (canMutate && mod && event.shiftKey && !event.altKey && event.key.toLowerCase() === "o") {
      event.preventDefault();
      onOpenSubTasks();
      return;
    }
    if (isEditableShortcutTarget(event.target)) return;
    if (mod && event.shiftKey && !event.altKey && (event.key === "," || event.key === "<")) {
      event.preventDefault();
      copyWithConfirmedNumber("link");
      return;
    }
    if (mod && !event.shiftKey && !event.altKey && event.key === ".") {
      event.preventDefault();
      copyWithConfirmedNumber("id");
      return;
    }
    const step = { j: "next", k: "previous" } as const;
    const key = event.key.toLowerCase();
    if (!mod && !event.altKey && !event.shiftKey && (key === "j" || key === "k")) {
      event.preventDefault();
      // A key that is held would run through the list.
      if (!event.repeat) onStep(step[key]);
      return;
    }

    if (!canMutate) return;

    if (mod && !event.shiftKey && !event.altKey && event.key === "Backspace") {
      event.preventDefault();
      onDeleteTask();
      return;
    }
    if (mod || event.altKey) return;

    const lower = event.key.toLowerCase();
    const markAsAt = markAsAtRef.current;
    markAsAtRef.current = null;
    if (!event.shiftKey && !event.repeat) {
      const relation =
        markAsAt !== null && event.timeStamp - markAsAt < MARK_AS_WINDOW_MS
          ? TASK_RELATION_COMMANDS.find(({ key }) => key === lower)
          : undefined;
      if (relation) {
        event.preventDefault();
        onTaskCommand(relation.id);
        return;
      }
      if (lower === "m") {
        markAsAtRef.current = event.timeStamp;
        return;
      }
    }
    if (lower === "c" && !event.shiftKey) {
      event.preventDefault();
      openNewTask();
      return;
    }
    if (lower === "l" && !event.shiftKey) {
      event.preventDefault();
      setActivePicker("labels");
      return;
    }
    if (lower === "s" && !event.shiftKey) {
      event.preventDefault();
      setActivePicker("status");
      return;
    }
    if (lower === "p" && event.shiftKey) {
      event.preventDefault();
      onSetParent();
      return;
    }
    if (lower === "p" && !event.shiftKey) {
      event.preventDefault();
      setActivePicker("priority");
      return;
    }
    if (lower === "a" && !event.shiftKey) {
      event.preventDefault();
      setActivePicker("assignee");
      return;
    }
    if (lower === "d" && event.shiftKey) {
      event.preventDefault();
      setActivePicker("dueDate");
    }
  });

  useEffect(() => {
    if (typeof window === "undefined") return;
    const listener = (event: globalThis.KeyboardEvent) => handleWindowKeyDown(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  return {
    copyWithConfirmedNumber,
    copyLinkHint: isAppleTaskKeyboard ? "\u2318\u21E7," : "Ctrl+Shift+,",
    copyIdHint: isAppleTaskKeyboard ? "\u2318." : "Ctrl+.",
    deleteHint: isAppleTaskKeyboard ? "\u2318\u232B" : "Ctrl+Bksp",
  };
}
