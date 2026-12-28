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
import {
  isAppleTaskKeyboard,
  isEditableShortcutTarget,
  isTaskComposingKey,
} from "./task-undo-stack.ts";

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
}: UseTaskDetailActionsOptions) {
  const copyAbortRef = useRef<AbortController | null>(null);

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
          text = buildTaskShareUrl(href, workspace.id, confirmed.identifier, { serviceOrigin });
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

    if (!canMutate) return;

    if (mod && !event.shiftKey && !event.altKey && event.key === "Backspace") {
      event.preventDefault();
      onDeleteTask();
      return;
    }
    if (mod || event.altKey) return;

    const lower = event.key.toLowerCase();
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
