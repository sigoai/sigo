import type { TaskDeliveryDecision, TaskDeliveryRow } from "@sigo/tasks/contract";

import type { TaskActivityRoster } from "./task-activity-people.tsx";

/** A row of a Result that is pressed. Its words start at the edge of the text. */
export const RESULT_ROW_CLASS =
  "-ml-2.5 flex min-h-8 w-fit max-w-[calc(100%+1.25rem)] cursor-pointer items-center gap-2.5 rounded-row border-0 bg-transparent px-2.5 text-left text-body text-fg no-underline outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus";

/** How people name one revision: `r2`. */
export function deliveryName({ revision }: Pick<TaskDeliveryRow, "revision">): string {
  return `r${String(revision)}`;
}

/** Who decided. The name of today comes before the one that was saved with the decision. */
export function decidedByWho(
  { accountId, name }: TaskDeliveryDecision,
  {
    roster,
    currentAccountId,
  }: { readonly roster: TaskActivityRoster; readonly currentAccountId: string | null },
  you: "You" | "you",
): string {
  if (accountId === currentAccountId) return you;
  return roster.get(accountId) ?? name ?? "a former member";
}

/** `acme/checkout#10812` for GitHub and what works like it, or the address without its scheme. */
export function readPullRequest(url: string): string {
  const { host, pathname } = new URL(url);
  const [, repository, number] =
    /^\/(.+?)\/(?:-\/merge_requests|pulls?)\/(\d+)\/?$/u.exec(pathname) ?? [];
  return repository && number ? `${repository}#${number}` : `${host}${pathname}`;
}
