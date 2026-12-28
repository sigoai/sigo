import type { Workspace } from "@sigo/workspaces/contract";
import {
  useWorkspaces,
  workspacesLoadProblem,
  type WorkspacesApi,
} from "@sigo/workspaces/headless";
import { Link, useNavigate } from "@tanstack/react-router";
import { FileText, ChevronDown, ChevronRight, Settings, UserPlus } from "lucide-react";
import { useId, useState } from "react";

import {
  Button,
  cn,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
  InitialTile,
  RailScrollArea,
  Skeleton,
  StatusDot,
} from "../../../ui/index.ts";
import { useExplainerAccess } from "../../explainers/explainer-availability.ts";
import { explainerLink } from "../../explainers/explainer-links.ts";
import { useAccountInbox } from "../../inbox/account-inbox.ts";
import { NewWorkspaceDialog } from "../../workspaces/new-workspace-dialog.tsx";
import { useKnownWorkspaces } from "../../workspaces/use-known-workspaces.ts";
import {
  useAccountWorkspaceInbox,
  WorkspaceInboxDoneRows,
  WorkspaceInboxNeedsYouRows,
} from "../../workspaces/workspace-inbox-items.tsx";
import { workspacePages, type WorkspacePage } from "../../workspaces/workspace-pages.ts";
import { workspaceTone } from "../../workspaces/workspace-switcher.tsx";
import {
  shownWorkspaceId,
  workspaceMembersLink,
  workspaceSettingsOf,
  workspacesLink,
  workspaceTabLink,
} from "../../workspaces/workspaces-links.ts";
import { useLastFailure } from "../last-failure.ts";
import type { PageInFront } from "../navigation/page-in-front.ts";
import { AddButton, ListHead, ListSays } from "./list-head.tsx";
import { nestedRowClass, ownPageOnly, spaceRowClass } from "./sidebar-row.ts";

/** Somebody waits for the person here. */
function NeedsYouMark() {
  return (
    <>
      <span className="sr-only">Needs you</span>
      <StatusDot status="attention" />
    </>
  );
}

function WorkspaceRow({
  workspace,
  page,
  pages,
  waits,
}: {
  workspace: Workspace;
  /** Its page in front. */
  page: WorkspacePage | undefined;
  /** Its pages, while they are listed. */
  pages: readonly WorkspacePage[] | undefined;
  waits: boolean;
}) {
  const navigate = useNavigate();
  const { id, name, color } = workspace;
  const open = pages !== undefined;
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <div
      role="group"
      aria-label={name}
      data-slot="workspace-branch"
      className="flex flex-col gap-px"
    >
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <Link
            {...workspacesLink(id)}
            data-slot="workspace-row"
            data-workspace-id={id}
            activeOptions={ownPageOnly}
            aria-expanded={open}
            title={name}
            className={cn(
              spaceRowClass,
              "gap-2 text-fg! aria-[current=page]:bg-transparent data-[state=open]:bg-fill-hover",
            )}
          >
            <InitialTile name={name} tone={workspaceTone(color)} size="sm" />
            <span className="min-w-0 flex-1 truncate">{name}</span>
            {waits && <NeedsYouMark />}
            <Chevron aria-hidden="true" className="size-3 flex-none text-fg-subtle" />
          </Link>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuItem onSelect={() => void navigate(workspaceMembersLink(id))}>
            <UserPlus aria-hidden="true" />
            Invite people…
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => void navigate(workspaceSettingsOf(id, "general"))}>
            <Settings aria-hidden="true" />
            Workspace settings
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
      {pages?.map((name) => (
        <Link
          key={name}
          {...workspaceTabLink(id, name)}
          data-slot="workspace-page-row"
          activeOptions={ownPageOnly}
          aria-current={name === page ? "page" : undefined}
          className={cn(nestedRowClass, "h-7.5 pl-8.25 text-fg!")}
        >
          <span className="min-w-0 flex-1 truncate">{name}</span>
        </Link>
      ))}
    </div>
  );
}

/** Every Workspace, the pages of the open one, and the person's own Explainers (DeskNavigation `place=workspaces`). */
export function WorkspacesList({ inFront }: { inFront: PageInFront }) {
  const { api, items, notifications } = useAccountWorkspaceInbox(true);
  if (!api) return null;
  return (
    <AccountWorkspaces api={api} items={items} notifications={notifications} inFront={inFront} />
  );
}

function AccountWorkspaces({
  api,
  items,
  notifications,
  inFront,
}: {
  api: WorkspacesApi;
  inFront: PageInFront;
} & Pick<ReturnType<typeof useAccountWorkspaceInbox>, "items" | "notifications">) {
  const head = useId();
  const navigate = useNavigate();
  const [creating, setCreating] = useState(false);
  const { waiting, now } = useAccountInbox();
  const query = useWorkspaces(api);
  const { list } = useKnownWorkspaces(api, query);
  const failure = useLastFailure(query);
  const failed = list.length === 0 && failure !== null;
  // A Service without Workspaces has nothing to add to, and nothing to try again.
  const unavailable = failed && workspacesLoadProblem(failure) === "unavailable";
  const explainers = useExplainerAccess().enabled;
  const shown =
    inFront.kind === "workspaces" ? shownWorkspaceId(inFront.requested, list) : undefined;
  // Its pages stay listed while an Explainer of the person is in front, so no row moves.
  const [last, setLast] = useState(shown);
  if (shown && shown !== last) setLast(shown);
  const open = shown ?? last;
  const waitsIn = new Set(
    waiting.flatMap((thing) => {
      if (thing.kind === "mention") return [thing.mention.workspace.id];
      return thing.kind === "workspace_request" ? [thing.item.workspace.id] : [];
    }),
  );
  return (
    <section
      aria-labelledby={head}
      data-slot="workspaces-list"
      className="flex min-h-0 flex-1 flex-col px-2.5 pb-2.5"
    >
      <ListHead
        id={head}
        title="Workspaces"
        action={!unavailable && <AddButton label="New Workspace" onAdd={() => setCreating(true)} />}
      />
      <RailScrollArea className="-mr-2.5" contentClassName="flex flex-col gap-px">
        {items.length > 0 && (
          <section aria-label="Needs you" className="mb-3 flex flex-col gap-px">
            <WorkspaceInboxNeedsYouRows api={api} items={items} now={now} />
          </section>
        )}
        {unavailable && <ListSays>Not available on this Service.</ListSays>}
        {failed && !unavailable && (
          <div
            role="status"
            className="flex items-center gap-2 px-2.25 py-1 text-label text-fg-subtle"
          >
            <span className="min-w-0 flex-1">Could not load your Workspaces</span>
            <Button variant="secondary" size="small" onClick={() => void query.refetch()}>
              Try again
            </Button>
          </div>
        )}
        {list.length === 0 && query.isPending && !failed && (
          <div
            role="status"
            aria-label="Loading Workspaces"
            className="flex h-7.5 items-center gap-2 pl-2.25"
          >
            <Skeleton className="size-5 flex-none rounded-inner" />
            <Skeleton className="h-2.5 w-24 rounded-capsule" />
          </div>
        )}
        {list.length === 0 && query.isSuccess && <ListSays>Where a team keeps its work.</ListSays>}
        {list.map((workspace) => (
          <WorkspaceRow
            key={workspace.id}
            workspace={workspace}
            page={
              inFront.kind === "workspaces" && workspace.id === shown ? inFront.page : undefined
            }
            pages={workspace.id === open ? workspacePages(explainers) : undefined}
            waits={waitsIn.has(workspace.id)}
          />
        ))}
        {explainers && (
          <Link
            {...explainerLink()}
            data-slot="my-explainers"
            activeOptions={ownPageOnly}
            aria-current={inFront.kind === "explainers" ? "page" : undefined}
            className={cn(spaceRowClass, "mt-3 gap-2 text-fg!")}
          >
            <span className="grid size-5 flex-none place-items-center text-fg-subtle">
              <FileText aria-hidden="true" className="size-4" />
            </span>
            <span className="min-w-0 flex-1 truncate">My Explainers</span>
          </Link>
        )}
        {notifications.length > 0 && (
          <section aria-label="Done" className="mt-3 flex flex-col gap-px">
            <WorkspaceInboxDoneRows api={api} notifications={notifications} now={now} />
          </section>
        )}
      </RailScrollArea>
      <NewWorkspaceDialog
        api={api}
        workspaces={list}
        open={creating}
        onOpenChange={setCreating}
        onCreated={(workspace) => {
          setCreating(false);
          void navigate(workspacesLink(workspace.id));
        }}
      />
    </section>
  );
}
