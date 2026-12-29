import type { FollowersState } from "@sigo/comments/client";

import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../../ui/index.ts";
import type { TaskActivityRoster } from "./task-activity-people.tsx";

const LIST = new Intl.ListFormat("en", { style: "long", type: "conjunction" });

/** Who else follows the Task, or undefined when nobody does. People without a known name are counted. */
export function otherFollowers(
  accountIds: FollowersState["accountIds"],
  accountId: string,
  roster: TaskActivityRoster,
): string | undefined {
  const others = [...accountIds].filter((id) => id !== accountId);
  if (others.length === 0) return undefined;
  const names = others
    .flatMap((id) => roster.get(id) ?? [])
    .toSorted((a, b) => a.localeCompare(b, "en"));
  const unnamed = others.length - names.length;
  const [one, many] = names.length > 0 ? ["other", "others"] : ["person", "people"];
  if (unnamed > 0) names.push(`${String(unnamed)} ${unnamed === 1 ? one : many}`);
  return `${LIST.format(names)} ${others.length === 1 ? "follows" : "follow"} it`;
}

/** Says whether the reader hears about a Task and changes it, and who else does (decision 0215). */
export function TaskFollowButton({
  document = false,
  followers,
  accountId,
  roster,
  onChange,
}: {
  readonly document?: boolean;
  readonly followers: FollowersState["accountIds"];
  readonly accountId: string;
  readonly roster: TaskActivityRoster;
  readonly onChange: (following: boolean) => void;
}) {
  const following = followers.has(accountId);
  const others = otherFollowers(followers, accountId, roster);
  return (
    <TooltipProvider delayDuration={400}>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            aria-pressed={following}
            onClick={() => onChange(!following)}
            className="-mr-2.25 ml-auto h-7 flex-none cursor-pointer rounded-capsule border-0 bg-transparent px-2.25 text-label text-fg-subtle outline-none hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
          >
            {following ? "Following" : "Follow"}
          </button>
        </TooltipTrigger>
        <TooltipContent
          side="bottom"
          align="end"
          sideOffset={5}
          showArrow={false}
          color="popover"
          className="max-w-72"
        >
          <p className="m-0">
            {document
              ? following
                ? "You hear about new comments here. Press to stop"
                : "Hear about new comments here"
              : following
                ? "You hear about this Task. Press to stop"
                : "Hear about this Task"}
          </p>
          {others !== undefined && (
            <p className="m-0 text-fg-muted">
              {others}
              {following && " too"}
            </p>
          )}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
