import type { Workspace } from "@sigo/workspaces/contract";
import type { WorkspacesApi } from "@sigo/workspaces/headless";
import { Link, Navigate, useNavigate } from "@tanstack/react-router";

import { Button, cn, Dialog, DialogClose, DialogContent, DialogTitle } from "../../ui/index.ts";
import { useDesktopHost } from "../desktop-host/use-desktop-host.ts";
import { WORKSPACE_SWATCH } from "./workspace-color-radios.tsx";
import { WorkspaceGeneralSettings } from "./workspace-general-settings.tsx";
import { WorkspaceLabelsSettings } from "./workspace-labels-settings.tsx";
import { useWorkspaceLark } from "./workspace-lark-api.ts";
import { WorkspaceLarkSettings } from "./workspace-lark-settings.tsx";
import { WorkspaceMembersSettings } from "./workspace-members-settings.tsx";
import { WorkspaceStatusesSettings } from "./workspace-statuses-settings.tsx";
import {
  closeWorkspaceSettingsLink,
  workspaceSettingsLink,
  workspacesLink,
  type WorkspaceSettingsPage,
} from "./workspaces-links.ts";

// Workspace settings (board DeskWorkspaceGeneral, decision 0074): the same modal frame as account Settings, over the Workspaces
// view, for one Workspace. The nav column is headed by the Workspace's tile and name. Owners and Members edit Statuses; Guests do not see it.

const PAGES = [
  { page: "general", label: "General" },
  { page: "members", label: "Members" },
  { page: "statuses", label: "Statuses" },
  { page: "labels", label: "Labels" },
  { page: "lark", label: "Lark" },
] as const satisfies readonly { page: WorkspaceSettingsPage; label: string }[];

const PAGE_TITLE: Record<WorkspaceSettingsPage, string> = {
  general: "General",
  members: "Members",
  statuses: "Statuses",
  labels: "Labels",
  lark: "Lark",
};

function CloseIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M4 4l8 8M12 4l-8 8" />
    </svg>
  );
}

export function WorkspaceSettingsDialog({
  api,
  workspace,
  workspaces,
  page,
  onWorkspaceExit,
}: {
  api: WorkspacesApi;
  workspace: Workspace;
  /** Every Workspace the Account belongs to, for the local key conflict check. */
  workspaces: readonly Workspace[];
  page: WorkspaceSettingsPage;
  /** Runs after the user voluntarily deleted or left this Workspace. */
  onWorkspaceExit: () => void;
}) {
  const navigate = useNavigate();
  const desktop = useDesktopHost();
  const { transport, query: lark } = useWorkspaceLark(workspace.id, workspace.role === "owner");
  const showLark = workspace.role === "owner" && !!transport && !!lark.data;
  if (page === "lark" && (workspace.role !== "owner" || lark.data === null)) {
    return <Navigate {...closeWorkspaceSettingsLink()} replace />;
  }
  if ((page === "labels" || page === "statuses") && workspace.role === "guest") {
    return <Navigate {...closeWorkspaceSettingsLink()} replace />;
  }
  return (
    <Dialog
      open
      closeOnRouteChange={false}
      onOpenChange={(open) => {
        if (!open) void navigate(closeWorkspaceSettingsLink());
      }}
    >
      <DialogContent
        data-slot="workspace-settings-dialog"
        showCloseButton={false}
        aria-describedby={undefined}
        onEscapeKeyDown={(event) => {
          const target = event.target;
          if (
            target instanceof Element &&
            target.closest('[data-slot="status-picker"], [data-keyboard-dragging="true"]')
          ) {
            event.preventDefault();
          }
        }}
        className={cn(
          // Same frame as account Settings (DeskSettingsNav / decision 0055): surface-card pane with a surface-card-dim rail.
          "flex gap-0 overflow-hidden border-0 bg-surface-card p-0",
          "max-sm:top-0 max-sm:flex-col max-sm:rounded-none",
          "sm:max-h-[calc(100dvh-4rem)] sm:rounded-panel",
          page === "lark" ? "sm:h-140 sm:max-w-190" : "sm:h-209 sm:max-w-240",
        )}
      >
        <DialogTitle className="sr-only">Workspace settings: {workspace.name}</DialogTitle>
        <aside
          className={cn(
            "flex flex-none flex-col gap-3 bg-surface-card-dim max-sm:pt-4 sm:py-4",
            page === "lark" ? "sm:w-43" : "sm:w-52",
          )}
        >
          <div className="flex items-center gap-2.5 px-4.5">
            <span
              aria-hidden="true"
              className={cn("size-3.5 flex-none rounded-tile", WORKSPACE_SWATCH[workspace.color])}
            />
            <span className="flex min-w-0 flex-col">
              <span className="truncate text-body-lg font-semibold text-fg">{workspace.name}</span>
              <span className="text-label text-fg-subtle">Workspace settings</span>
            </span>
          </div>
          <nav
            aria-label="Workspace settings"
            className="flex gap-px max-sm:overflow-x-auto max-sm:px-3 max-sm:pb-2 sm:flex-col sm:px-2"
          >
            {PAGES.filter((item) =>
              item.page === "lark"
                ? showLark
                : workspace.role !== "guest" || item.page === "general" || item.page === "members",
            ).map((item) =>
              item.page === page ? (
                <span
                  key={item.label}
                  aria-current="page"
                  className="flex h-7.5 flex-none items-center rounded-row bg-fill-selected px-2.5 text-body font-semibold text-fg"
                >
                  {item.label}
                </span>
              ) : (
                <Link
                  key={item.label}
                  {...workspaceSettingsLink(item.page)}
                  className="flex h-7.5 flex-none items-center rounded-row px-2.5 text-body text-fg no-underline hover:bg-fill-regular"
                >
                  {item.label}
                </Link>
              ),
            )}
          </nav>
        </aside>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <header
            data-slot="workspace-settings-header"
            className="flex flex-none items-center gap-3 pt-3 pr-3 pb-1 pl-8 max-sm:pl-4"
          >
            <h3 className="m-0 flex-1 text-body-lg font-bold">{PAGE_TITLE[page]}</h3>
            <DialogClose asChild>
              <Button
                type="button"
                variant="ghost"
                size="small"
                iconOnly
                aria-label="Close Workspace settings"
                className="size-7 text-fg-subtle hover:text-fg"
              >
                <CloseIcon />
              </Button>
            </DialogClose>
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto">
            <div className="mx-auto flex max-w-180 flex-col gap-4.5 px-8 pt-1 pb-6 max-sm:px-4">
              {page === "lark" ? (
                showLark && transport && lark.data && !(desktop && lark.isRefetchError) ? (
                  <WorkspaceLarkSettings
                    key={workspace.id}
                    transport={transport}
                    id={workspace.id}
                    name={workspace.name}
                    settings={{ ...lark.data, address: workspace.address }}
                    refresh={() => void lark.refetch()}
                  />
                ) : lark.isError ? (
                  <Button onClick={() => void lark.refetch()}>Retry loading Lark settings</Button>
                ) : (
                  <p role="status">Loading Lark settings...</p>
                )
              ) : page === "members" ? (
                <WorkspaceMembersSettings key={workspace.id} api={api} workspace={workspace} />
              ) : page === "statuses" ? (
                <WorkspaceStatusesSettings key={workspace.id} />
              ) : page === "labels" ? (
                <WorkspaceLabelsSettings key={workspace.id} />
              ) : (
                <WorkspaceGeneralSettings
                  api={api}
                  workspace={workspace}
                  workspaces={workspaces}
                  onDeleted={() => {
                    onWorkspaceExit();
                    void navigate(workspacesLink());
                  }}
                  onLeft={() => {
                    onWorkspaceExit();
                    void navigate(workspacesLink());
                  }}
                />
              )}
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
