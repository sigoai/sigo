const HIDE_COMPLETED_SUB_TASKS_KEY = "sigo:hide-completed-sub-tasks:v1";

export function readHideCompletedSubTasks(): boolean {
  try {
    return localStorage.getItem(HIDE_COMPLETED_SUB_TASKS_KEY) === "true";
  } catch {
    return false;
  }
}

export function writeHideCompletedSubTasks(hidden: boolean): void {
  try {
    if (hidden) localStorage.setItem(HIDE_COMPLETED_SUB_TASKS_KEY, "true");
    else localStorage.removeItem(HIDE_COMPLETED_SUB_TASKS_KEY);
  } catch {
    // Device storage is optional while the Task is open.
  }
}
