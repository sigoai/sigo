import { Ellipsis } from "lucide-react";
import { Fragment } from "react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../../ui/index.ts";

export interface TaskCommentAction {
  readonly label: string;
  readonly onSelect: () => void;
}

/** What may be done with a comment, in groups with a line between them. An empty group draws nothing. */
export type TaskCommentActions = readonly (readonly TaskCommentAction[])[];

/**
 * A round button that is seen under the pointer, and while it or the one beside it has the focus or is open.
 * It carries `data-comment-tool`.
 */
export const TASK_COMMENT_TOOL_CLASS =
  "grid size-6 flex-none cursor-pointer place-items-center rounded-capsule border-0 bg-transparent p-0 text-fg-muted opacity-0 outline-none group-hover/comment:opacity-100 group-has-[[data-comment-tool]:focus-visible]/comment:opacity-100 group-has-[[data-comment-tool][data-state=open]]/comment:opacity-100 hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus data-[state=open]:bg-fill-selected pointer-coarse:opacity-100";

/**
 * The tools of a comment (TaskActivity board). They are seen under the pointer and with the focus, and keep
 * their place on the other comments, so nothing moves.
 */
export function TaskCommentMenu({
  author,
  actions,
}: {
  readonly author: string;
  readonly actions: TaskCommentActions;
}) {
  const groups = actions.filter((group) => group.length > 0);
  if (groups.length === 0) return null;
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          data-slot="task-comment-more"
          data-comment-tool=""
          aria-label={`More actions for the comment by ${author}`}
          title="More"
          className={TASK_COMMENT_TOOL_CLASS}
        >
          <Ellipsis aria-hidden="true" className="size-3.5" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        {groups.map((group, index) => (
          <Fragment key={group[0]?.label}>
            {index > 0 && <DropdownMenuSeparator />}
            {group.map(({ label, onSelect }) => (
              <DropdownMenuItem key={label} onSelect={onSelect}>
                {label}
              </DropdownMenuItem>
            ))}
          </Fragment>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
