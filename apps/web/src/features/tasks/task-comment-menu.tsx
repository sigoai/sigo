import { Ellipsis } from "lucide-react";
import { Fragment } from "react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../../ui/index.ts";
import { COMMENT_TOOL_CLASS } from "../comments/comment-tool.ts";

export interface TaskCommentAction {
  readonly label: string;
  readonly onSelect: () => void;
}

/** What may be done with a comment, in groups with a line between them. An empty group draws nothing. */
export type TaskCommentActions = readonly (readonly TaskCommentAction[])[];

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
          className={COMMENT_TOOL_CLASS}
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
