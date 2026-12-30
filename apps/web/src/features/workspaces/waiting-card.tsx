import type { WorkspaceInboxWaitingItem } from "@sigo/workspaces/contract";
import { useId, type Ref } from "react";

import { Avatar, AvatarFallback, Button } from "../../ui/index.ts";
import { formatTaskUpdatedTime } from "../tasks/index.ts";

/**
 * Somebody waits for the person (DeskWorkspaceWaiting board, `mention` and `assignment`; rule M14): who, where, since when,
 * and their words. `Open` goes to the discussion, which settles it; `Later` only closes the card.
 */
export function WaitingCard({
  item,
  elsewhere,
  now,
  onOpen,
  onLater,
  ref,
}: {
  readonly item: WorkspaceInboxWaitingItem;
  /** It is in a Workspace that is not the open one, so the card names it. */
  readonly elsewhere: boolean;
  readonly now: number;
  readonly onOpen: () => void;
  readonly onLater: () => void;
  readonly ref?: Ref<HTMLElement> | undefined;
}) {
  const titleId = useId();
  const { workspace, subject, actorName, via, excerpt, at } = item;
  const name = actorName ?? "Former member";
  return (
    <section
      ref={ref}
      tabIndex={-1}
      data-slot="waiting-mention"
      aria-labelledby={titleId}
      className="pointer-events-auto box-border w-full max-w-178 rounded-panel bg-surface-popover px-4 py-3.5 text-body text-fg shadow-composer outline-none focus-visible:shadow-composer-focus"
    >
      <div className="mb-2 flex items-center gap-2 text-fg-subtle">
        <Avatar aria-hidden="true" size="xs">
          <AvatarFallback className="text-caption font-semibold text-fg">
            {name.trim().slice(0, 1).toUpperCase()}
          </AvatarFallback>
        </Avatar>
        <span className="min-w-0 flex-1 truncate">
          <span className="font-medium text-fg">{via === null ? name : `${name} via ${via}`}</span>{" "}
          {item.reason === "assignment"
            ? `gave you ${item.subject.key}`
            : `mentioned you in ${subject.kind === "task" ? subject.key : "a Document"}`}
          {elsewhere && ` · ${workspace.name}`}
        </span>
        <time dateTime={new Date(at).toISOString()} className="flex-none text-label tabular-nums">
          {formatTaskUpdatedTime(at, now)}
        </time>
      </div>
      <h2 id={titleId} className="m-0 text-body-xl leading-5.5 font-semibold wrap-anywhere text-fg">
        {subject.title}
      </h2>
      {excerpt && (
        <p className="m-0 mt-0.5 line-clamp-2 wrap-anywhere text-fg-muted">{`\u201c${excerpt}\u201d`}</p>
      )}
      <div className="mt-3.5 flex items-center justify-between gap-2">
        <Button type="button" variant="primary" onClick={onOpen}>
          Open
        </Button>
        <Button type="button" variant="ghost" onClick={onLater} className="text-fg-muted">
          Later
        </Button>
      </div>
    </section>
  );
}
