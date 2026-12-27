import type { TaskComment } from "@sigo/tasks/contract";
import type { WorkspaceMember } from "@sigo/workspaces/contract";

/** Names of the current members by Account id. Empty while the roster is not known, as it is offline. */
export type TaskActivityRoster = ReadonlyMap<string, string>;

export function taskActivityRoster(members: readonly WorkspaceMember[]): TaskActivityRoster {
  return new Map(members.map(({ accountId, name }) => [accountId, name]));
}

/** Without a roster nobody can be told to have left. */
export function hasLeft(roster: TaskActivityRoster, accountId: string): boolean {
  return roster.size > 0 && !roster.has(accountId);
}

export function commentAuthor(
  { authorId, authorName }: Pick<TaskComment, "authorId" | "authorName">,
  roster: TaskActivityRoster,
  currentAccountId: string | null,
): { readonly name: string; readonly former: boolean } {
  const former = hasLeft(roster, authorId);
  const name = roster.get(authorId) ?? authorName;
  if (name) return { name, former };
  if (authorId === currentAccountId) return { name: "You", former: false };
  return { name: former ? "Former member" : "Member", former: false };
}

/** The letter of a person, 18px, beside the name that it stands for. */
export function PersonMark({ name }: { readonly name: string }) {
  return (
    <span
      aria-hidden="true"
      className="grid size-4.5 flex-none place-items-center rounded-capsule bg-fill-strong text-caption leading-none font-semibold text-fg-muted"
    >
      {name.trim().slice(0, 1).toLocaleUpperCase() || "?"}
    </span>
  );
}
