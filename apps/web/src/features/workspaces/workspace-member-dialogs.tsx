import type { Workspace, WorkspaceMember } from "@sigo/workspaces/contract";
import {
  useLeaveWorkspace,
  useRemoveWorkspaceMember,
  useSetWorkspaceMemberRole,
  useWorkspaceMemberImpact,
  useWorkspaceMembers,
  type WorkspacesApi,
} from "@sigo/workspaces/headless";
import { ChevronDown } from "lucide-react";
import { useState, type ReactElement } from "react";

import {
  Alert,
  AlertDescription,
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
  Popover,
  PopoverAnchor,
  PopoverContent,
} from "../../ui/index.ts";
import { workspaceFailureMessage } from "./workspace-copy.ts";
import {
  demoteToGuestMessage,
  leaveConsequences,
  reassignCandidates,
  removalConsequences,
} from "./workspace-members.ts";

// Member removal, role demotion, and Leave Workspace confirmations (boards DeskWorkspaceMembers states `remove` / `roleChange`
// and DeskWorkspaceGeneral state `member`, decision 0105). Each dialog lists only the consequences that actually apply.

const ZERO_IMPACT = {
  openTasks: 0,
  bots: 0,
  inProgressAttempts: 0,
  reviewRequests: 0,
  pendingInvitations: 0,
} as const;

const UNASSIGNED_VALUE = "__none__";

export function RemoveMemberDialog({
  api,
  workspace,
  member,
  members,
  open,
  onOpenChange,
}: {
  api: WorkspacesApi;
  workspace: Workspace;
  member: WorkspaceMember;
  members: readonly WorkspaceMember[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const remove = useRemoveWorkspaceMember(api);
  const impactQuery = useWorkspaceMemberImpact(api, workspace.id, member.accountId, {
    enabled: open,
  });
  const impact = impactQuery.data ?? ZERO_IMPACT;
  const consequences = removalConsequences(member.name, impact);
  const candidates = reassignCandidates(members, member.accountId);
  const [reassignTo, setReassignTo] = useState<string>(UNASSIGNED_VALUE);
  const selectedCandidate = candidates.find(({ accountId }) => accountId === reassignTo);
  const reassignLabel = selectedCandidate ? selectedCandidate.name : "Leave without owner";
  const failure = remove.isError ? workspaceFailureMessage(remove.error, "remove") : undefined;

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          setReassignTo(UNASSIGNED_VALUE);
          remove.reset();
        }
        onOpenChange(next);
      }}
    >
      <AlertDialogContent className="gap-3.5 bg-surface-card p-5 sm:max-w-110">
        <AlertDialogHeader className="gap-3">
          <AlertDialogTitle>
            Remove {member.name} from {workspace.name}?
          </AlertDialogTitle>
          <AlertDialogDescription asChild>
            <ul className="m-0 flex list-none flex-col gap-1.5 p-0 text-body text-fg-muted">
              {consequences.map((line) => (
                <li key={line} className="flex gap-2">
                  <span
                    aria-hidden="true"
                    className="mt-2 size-1 flex-none rounded-capsule bg-fg-subtle"
                  />
                  <span>{line}</span>
                </li>
              ))}
            </ul>
          </AlertDialogDescription>
        </AlertDialogHeader>

        {impact.openTasks > 0 && (
          <div className="flex items-center gap-3 rounded-card bg-fill-regular px-3 py-2.5">
            <span className="flex-1 text-body font-medium text-fg">
              {member.name}’s {impact.openTasks} open {impact.openTasks === 1 ? "Task" : "Tasks"}
            </span>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  size="small"
                  variant="secondary"
                  aria-label={`${member.name}’s ${impact.openTasks} open ${impact.openTasks === 1 ? "Task" : "Tasks"}: ${reassignLabel}`}
                  className="h-7 w-44 justify-between rounded-capsule bg-surface-card px-2.5 text-label font-medium text-fg"
                >
                  <span className="truncate">{reassignLabel}</span>
                  <ChevronDown aria-hidden="true" className="size-3 flex-none text-fg-subtle" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-48">
                <DropdownMenuRadioGroup value={reassignTo} onValueChange={setReassignTo}>
                  <DropdownMenuRadioItem value={UNASSIGNED_VALUE}>
                    Leave without owner
                  </DropdownMenuRadioItem>
                  {candidates.map((candidate) => (
                    <DropdownMenuRadioItem key={candidate.accountId} value={candidate.accountId}>
                      {candidate.name}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )}

        {failure && (
          <Alert variant="destructive">
            <AlertDescription>{failure}</AlertDescription>
          </Alert>
        )}

        <AlertDialogFooter className="mt-0.5 [&>button]:h-7 [&>button]:flex-none [&>button]:rounded-capsule [&>button]:px-3 [&>button]:text-label [&>button]:leading-none">
          <AlertDialogCancel disabled={remove.isPending} className="bg-fill-strong font-medium">
            Cancel
          </AlertDialogCancel>
          <Button
            type="button"
            variant="destructive"
            className="font-semibold"
            loading={remove.isPending}
            onClick={() =>
              remove.mutate(
                {
                  id: workspace.id,
                  accountId: member.accountId,
                  ...(reassignTo !== UNASSIGNED_VALUE && { reassignTasksTo: reassignTo }),
                },
                { onSuccess: () => onOpenChange(false) },
              )
            }
          >
            Remove
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function DemoteGuestPopover({
  api,
  workspaceId,
  member,
  open,
  onOpenChange,
  children,
}: {
  api: WorkspacesApi;
  workspaceId: string;
  member: WorkspaceMember;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The role button this confirmation popover anchors to. */
  children: ReactElement;
}) {
  const setRole = useSetWorkspaceMemberRole(api);
  const impactQuery = useWorkspaceMemberImpact(api, workspaceId, member.accountId, {
    enabled: open,
  });
  const botCount = impactQuery.data?.bots ?? 0;
  const failure = setRole.isError ? workspaceFailureMessage(setRole.error, "role") : undefined;

  return (
    <Popover
      modal
      open={open}
      onOpenChange={(next) => {
        if (!next) setRole.reset();
        onOpenChange(next);
      }}
    >
      <PopoverAnchor asChild>{children}</PopoverAnchor>
      <PopoverContent
        role="alertdialog"
        aria-label={`Make ${member.name} a Guest?`}
        align="end"
        sideOffset={6}
        className="flex w-70 flex-col gap-2.5 rounded-card p-3"
      >
        <span className="text-body font-semibold text-fg-on-popover">
          Make {member.name} a Guest?
        </span>
        <span className="text-label text-fg-muted">
          {demoteToGuestMessage(member.name, botCount)}
        </span>
        {failure && (
          <p role="alert" className="m-0 text-label text-danger">
            {failure}
          </p>
        )}
        <div className="flex justify-end gap-1.5">
          <Button
            type="button"
            size="small"
            variant="secondary"
            disabled={setRole.isPending}
            className="h-7 rounded-capsule bg-fill-strong px-3 text-label font-medium"
            onClick={() => onOpenChange(false)}
          >
            Cancel
          </Button>
          <Button
            type="button"
            size="small"
            variant="primary"
            loading={setRole.isPending}
            className="h-7 rounded-capsule px-3 text-label font-semibold"
            onClick={() =>
              setRole.mutate(
                { id: workspaceId, accountId: member.accountId, role: "guest" },
                { onSuccess: () => onOpenChange(false) },
              )
            }
          >
            Make Guest
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

export function LeaveWorkspaceDialog({
  api,
  workspace,
  onLeft,
  children,
}: {
  api: WorkspacesApi;
  workspace: Workspace;
  /** Runs after leaving succeeds so the view moves off this Workspace cleanly. */
  onLeft: () => void;
  children: ReactElement;
}) {
  const leave = useLeaveWorkspace(api);
  const [open, setOpen] = useState(false);
  const membersQuery = useWorkspaceMembers(api, workspace.id, { enabled: open });
  const myAccountId = membersQuery.data?.find(({ you }) => you)?.accountId;
  const impactQuery = useWorkspaceMemberImpact(api, workspace.id, myAccountId ?? "", {
    enabled: open && Boolean(myAccountId),
  });
  const consequences = leaveConsequences(workspace.name, impactQuery.data ?? ZERO_IMPACT);
  const failure = leave.isError ? workspaceFailureMessage(leave.error, "leave") : undefined;

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) leave.reset();
        setOpen(next);
      }}
    >
      <AlertDialogTrigger asChild>{children}</AlertDialogTrigger>
      <AlertDialogContent className="gap-3.5 bg-surface-card p-5 sm:max-w-110">
        <AlertDialogHeader className="gap-3">
          <AlertDialogTitle>Leave {workspace.name}?</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <ul className="m-0 flex list-none flex-col gap-1.5 p-0 text-body text-fg-muted">
              {consequences.map((line) => (
                <li key={line} className="flex gap-2">
                  <span
                    aria-hidden="true"
                    className="mt-2 size-1 flex-none rounded-capsule bg-fg-subtle"
                  />
                  <span>{line}</span>
                </li>
              ))}
            </ul>
          </AlertDialogDescription>
        </AlertDialogHeader>
        {failure && (
          <Alert variant="destructive">
            <AlertDescription>{failure}</AlertDescription>
          </Alert>
        )}
        <AlertDialogFooter className="mt-0.5 [&>button]:h-7 [&>button]:flex-none [&>button]:rounded-capsule [&>button]:px-3 [&>button]:text-label [&>button]:leading-none">
          <AlertDialogCancel disabled={leave.isPending} className="bg-fill-strong font-medium">
            Cancel
          </AlertDialogCancel>
          <Button
            type="button"
            variant="destructive"
            className="font-semibold"
            loading={leave.isPending}
            onClick={() =>
              leave.mutate(
                { id: workspace.id },
                {
                  onSuccess: () => {
                    setOpen(false);
                    onLeft();
                  },
                },
              )
            }
          >
            Leave Workspace
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
