import { WORKSPACE_ERROR_CODES, type Workspace } from "@sigo/workspaces/contract";
import {
  workspaceErrorCode,
  workspacesQueryKeys,
  useWorkspaceAccessRequests,
  useWorkspaceInvitations,
  useWorkspaceMembers,
  useUpdateWorkspace,
  type WorkspacesApi,
} from "@sigo/workspaces/headless";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import { Button, Switch } from "../../ui/index.ts";
import { workspaceFailureMessage } from "./workspace-copy.ts";
import { WorkspaceInviteLinkControl } from "./workspace-invite-link.tsx";
import { MembershipHistory } from "./workspace-member-history.tsx";
import { MemberList } from "./workspace-member-list.tsx";
import { type MemberFilter } from "./workspace-members.ts";

// Workspace settings > Members (board DeskWorkspaceMembers, decision 0105): member list with All / Members / Guests / Pending
// filter and name/email search, Invite people dialog and Pending invitations management, Owner role changes (with
// Member -> Guest confirmation), ownership transfer (`Make Owner…`), row removal (with Remove confirmation and Task
// reassignment), Owner-only Invitations settings (`Members can invite` and `Invite link`), and Owner-only Membership
// history.

export type MembersTab = MemberFilter | "pending";

export const BASE_FILTERS = [
  { value: "all", label: "All" },
  { value: "members", label: "Members" },
  { value: "guests", label: "Guests" },
] as const satisfies readonly { value: MemberFilter; label: string }[];

export function isMembersTab(value: string, allowPending: boolean): value is MembersTab {
  return BASE_FILTERS.some((item) => item.value === value) || (allowPending && value === "pending");
}

export function WorkspaceMembersSettings({
  api,
  workspace,
}: {
  api: WorkspacesApi;
  workspace: Workspace;
}) {
  const queryClient = useQueryClient();
  const members = useWorkspaceMembers(api, workspace.id);
  const invitations = useWorkspaceInvitations(api, workspace.id, { enabled: workspace.canInvite });
  const accessRequests = useWorkspaceAccessRequests(api, workspace.id, {
    enabled: workspace.canInvite,
  });
  const owner = workspace.role === "owner";
  const accessLost =
    members.isError && workspaceErrorCode(members.error) === WORKSPACE_ERROR_CODES.notFound;

  useEffect(() => {
    if (!accessLost) return;
    // Propagate membership loss to the Workspaces view's detail query so it transitions to DeskWorkspaceNoAccess.
    void queryClient.invalidateQueries({
      queryKey: workspacesQueryKeys.detail(api.origin, workspace.id),
    });
  }, [accessLost, api.origin, queryClient, workspace.id]);

  if (accessLost) return null;
  return (
    <>
      <p className="m-0 -mb-1 text-label text-fg-muted">
        Members create and edit. Guests view, comment, and review, but can’t edit.
      </p>
      {members.data ? (
        <MemberList
          api={api}
          workspace={workspace}
          members={members.data}
          invitations={invitations.data ?? []}
          accessRequests={accessRequests.data ?? []}
          owner={owner}
          now={Math.max(
            members.dataUpdatedAt,
            invitations.dataUpdatedAt,
            accessRequests.dataUpdatedAt,
          )}
        />
      ) : members.isError ? (
        <div role="alert" className="flex items-center gap-3 text-label text-fg-muted">
          Could not load the members of {workspace.name}.
          <Button
            type="button"
            size="small"
            variant="secondary"
            className="h-7 rounded-capsule px-3 font-medium"
            onClick={() => void members.refetch()}
          >
            Try again
          </Button>
        </div>
      ) : (
        <p role="status" className="m-0 text-label text-fg-subtle">
          Loading members…
        </p>
      )}
      {owner && <InvitationsSettings api={api} workspace={workspace} />}
      {owner && <MembershipHistory api={api} workspaceId={workspace.id} />}
    </>
  );
}

function InvitationsSettings({ api, workspace }: { api: WorkspacesApi; workspace: Workspace }) {
  const update = useUpdateWorkspace(api);
  const failure = update.isError ? workspaceFailureMessage(update.error, "change") : undefined;

  return (
    <section aria-label="Invitations" className="flex flex-col gap-1.5">
      <h2 className="m-0 text-label font-semibold text-fg-subtle">Invitations</h2>
      <div className="border-t border-line-hair">
        <div className="flex min-h-14 items-center gap-3">
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="text-body font-medium text-fg">Members can invite</span>
            <span className="text-label text-fg-subtle">
              Members can invite people and approve requests
            </span>
          </span>
          <Switch
            size="md"
            aria-label="Members can invite"
            checked={workspace.membersCanInvite}
            disabled={update.isPending}
            onCheckedChange={(checked) => {
              update.mutate({
                id: workspace.id,
                version: workspace.version,
                membersCanInvite: checked,
              });
            }}
          />
        </div>
        <WorkspaceInviteLinkControl api={api} workspaceId={workspace.id} variant="settings" />
      </div>
      {failure && (
        <p role="alert" className="m-0 text-label text-danger">
          {failure}
        </p>
      )}
    </section>
  );
}
