import type { TaskParentRecovery } from "../contract/tasks.ts";

interface TaskParentRecoveryNotice {
  readonly message: string;
  readonly detail: string;
}

export function taskParentRecoveryNotice(
  identifier: string,
  recovery: TaskParentRecovery,
  action: "created" | "restored",
): TaskParentRecoveryNotice {
  const project =
    recovery.projectName === null ? "without a Project" : `in ${recovery.projectName}`;
  const verb = action === "restored" ? "was restored as" : "is";
  const message = `${identifier} ${verb} a top-level Task ${project}`;
  const reason = recovery.parentPurged ? "was permanently deleted" : "was deleted";
  const parent =
    recovery.parentIdentifier === "its former parent"
      ? "Its former parent"
      : `Its former parent ${recovery.parentIdentifier}`;
  const missingProject = recovery.projectPurged
    ? " Its former Project was permanently deleted."
    : "";
  return { message, detail: `${parent} ${reason}.${missingProject}` };
}

export function formatTaskParentRecovery(
  identifier: string,
  recovery: TaskParentRecovery,
  action: "created" | "restored",
): string {
  const { message, detail } = taskParentRecoveryNotice(identifier, recovery, action);
  return `${message}. ${detail}`;
}
