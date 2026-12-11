import { useWorkspaceMemberEvents, type WorkspacesApi } from "@sigo/workspaces/headless";
import { ChevronRight } from "lucide-react";
import { useId, useState } from "react";

import { Button, cn } from "../../ui/index.ts";
import { formatMemberEvent } from "./workspace-members.ts";

// Owner-only Membership history (board DeskWorkspaceMembers state `history`, decision 0105): collapsed by default,
// expands to show the last 20 membership events newest first.

export function MembershipHistory({
  api,
  workspaceId,
}: {
  api: WorkspacesApi;
  workspaceId: string;
}) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const events = useWorkspaceMemberEvents(api, workspaceId, { enabled: open });

  return (
    <section aria-label="Membership history" className="flex flex-col gap-1.5">
      <div className="border-t border-line-hair">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={listId}
          onClick={() => setOpen((current) => !current)}
          className="flex min-h-10 w-full cursor-pointer items-center gap-2 border-0 bg-transparent p-0 text-left text-body text-fg outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
        >
          <ChevronRight
            aria-hidden="true"
            className={cn(
              "size-3 flex-none text-fg-subtle transition-transform",
              open && "rotate-90",
            )}
          />
          <span className="flex-1 font-medium">Membership history</span>
          <span className="text-label text-fg-subtle">Last 20 events</span>
        </button>

        {open && (
          <div id={listId}>
            {events.data ? (
              events.data.length > 0 ? (
                <ol className="m-0 list-none pl-5">
                  {events.data.map((event) => {
                    const row = formatMemberEvent(event, events.dataUpdatedAt);
                    return (
                      <li
                        key={event.id}
                        className="flex min-h-9 items-center gap-2.5 text-label text-fg-muted not-first:border-t not-first:border-line-hair"
                      >
                        <span
                          aria-hidden="true"
                          className="grid size-5 flex-none place-items-center rounded-capsule bg-fill-strong text-caption font-semibold text-fg"
                        >
                          {row.letter}
                        </span>
                        <span className="min-w-0 flex-1">{row.text}</span>
                        <span className="flex-none text-label whitespace-nowrap text-fg-subtle">
                          {row.date}
                        </span>
                      </li>
                    );
                  })}
                </ol>
              ) : (
                <p role="status" className="m-0 pb-3 pl-5 text-label text-fg-subtle">
                  No membership events yet.
                </p>
              )
            ) : events.isError ? (
              <div
                role="alert"
                className="flex items-center gap-3 pb-3 pl-5 text-label text-fg-muted"
              >
                Could not load membership history.
                <Button
                  type="button"
                  size="small"
                  variant="secondary"
                  className="h-7 rounded-capsule px-3 font-medium"
                  onClick={() => void events.refetch()}
                >
                  Try again
                </Button>
              </div>
            ) : (
              <p role="status" className="m-0 pb-3 pl-5 text-label text-fg-subtle">
                Loading history…
              </p>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
