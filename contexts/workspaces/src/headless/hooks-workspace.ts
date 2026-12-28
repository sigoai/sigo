import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";

import {
  type AcceptWorkspaceTransferOutput,
  type CancelWorkspaceTransferInput,
  type CancelWorkspaceTransferOutput,
  type CreateWorkspaceInput,
  type CreateWorkspaceTransferInput,
  type DeclineWorkspaceTransferOutput,
  type DeletedWorkspace,
  type DeleteWorkspaceInput,
  type LeaveWorkspaceInput,
  type LeaveWorkspaceOutput,
  type RemoveWorkspaceMemberInput,
  type RemoveWorkspaceMemberOutput,
  type RespondWorkspaceTransferInput,
  type SetWorkspaceMemberRoleInput,
  type WorkspaceCollaborator,
  type WorkspaceInboxOutput,
  type WorkspaceMember,
  type WorkspaceMemberEvent,
  type WorkspaceMemberImpact,
  type WorkspaceOwnershipTransfer,
  type UpdateWorkspaceInput,
  type Workspace,
} from "../contract.ts";
import {
  LIST_RETRIES,
  LIST_RETRY_MS,
  rememberConflict,
  rememberWorkspace,
  workspacesLoadProblem,
  workspacesQueryKeys,
  type WorkspacesApi,
} from "./api.ts";
import { inviteLinkSecretKey, secretsByClient } from "./invite-link-secrets.ts";

// Workspace lifecycle, member management, and ownership transfer hooks.\n

export function useWorkspaces(
  api: WorkspacesApi,
  options?: { readonly enabled?: boolean },
): UseQueryResult<Workspace[]> {
  return useQuery({
    ...api.utils.list.queryOptions({ queryKey: workspacesQueryKeys.list(api.origin) }),
    refetchOnWindowFocus: "always",
    retry: (failures, error) =>
      workspacesLoadProblem(error) !== "unavailable" && failures < LIST_RETRIES,
    // The Service comes back without the person doing anything, and so does the list.
    refetchInterval: ({ state: { status, error } }) =>
      status === "error" && workspacesLoadProblem(error) !== "unavailable" && LIST_RETRY_MS,
    ...(options?.enabled !== undefined && { enabled: options.enabled }),
  });
}

/** One Workspace by id; `NOT_FOUND` for non-members, deleted Workspaces, and unknown ids. Refetches on window focus (ADR-0052). */
export function useWorkspace(
  api: WorkspacesApi,
  id: string,
  options?: { readonly enabled?: boolean },
): UseQueryResult<Workspace> {
  return useQuery({
    ...api.utils.get.queryOptions({
      input: { id },
      queryKey: workspacesQueryKeys.detail(api.origin, id),
    }),
    refetchOnWindowFocus: "always",
    ...(options?.enabled !== undefined && { enabled: options.enabled }),
  });
}

/** Members of one Workspace, the Owner first; emails only in the Owner's view. `NOT_FOUND` once the Account is not a member. */
export function useWorkspaceMembers(
  api: WorkspacesApi,
  id: string,
  options?: { readonly enabled?: boolean },
): UseQueryResult<WorkspaceMember[]> {
  return useQuery({
    ...api.utils.members.list.queryOptions({
      input: { id },
      queryKey: workspacesQueryKeys.members(api.origin, id),
    }),
    refetchOnWindowFocus: "always",
    ...(options?.enabled !== undefined && { enabled: options.enabled }),
  });
}

/** Last 20 membership history events of a Workspace (Owner only, newest first). */
export function useWorkspaceMemberEvents(
  api: WorkspacesApi,
  id: string,
  options?: { readonly enabled?: boolean },
): UseQueryResult<WorkspaceMemberEvent[]> {
  return useQuery({
    ...api.utils.members.events.queryOptions({
      input: { id },
      queryKey: workspacesQueryKeys.memberEvents(api.origin, id),
    }),
    ...(options?.enabled !== undefined && { enabled: options.enabled }),
  });
}

/** Consequences of removing or demoting `accountId` in Workspace `id`. */
export function useWorkspaceMemberImpact(
  api: WorkspacesApi,
  id: string,
  accountId: string,
  options?: { readonly enabled?: boolean },
): UseQueryResult<WorkspaceMemberImpact> {
  return useQuery({
    ...api.utils.members.impact.queryOptions({
      input: { id, accountId },
      queryKey: workspacesQueryKeys.memberImpact(api.origin, id, accountId),
    }),
    ...(options?.enabled !== undefined && { enabled: options.enabled }),
  });
}

/** Changes a non-Owner member between Member and Guest (Owner only). */
export function useSetWorkspaceMemberRole(
  api: WorkspacesApi,
): UseMutationResult<WorkspaceMember, Error, SetWorkspaceMemberRoleInput> {
  const queryClient = useQueryClient();
  return useMutation(
    api.utils.members.setRole.mutationOptions({
      onSuccess: async (member, input) => {
        queryClient.setQueryData<WorkspaceMember[]>(
          workspacesQueryKeys.members(api.origin, input.id),
          (list) => list?.map((item) => (item.accountId === member.accountId ? member : item)),
        );
        await Promise.all([
          queryClient.invalidateQueries({
            queryKey: workspacesQueryKeys.members(api.origin, input.id),
          }),
          queryClient.invalidateQueries({
            queryKey: workspacesQueryKeys.memberEvents(api.origin, input.id),
          }),
        ]);
      },
    }),
  );
}

/** Removes a member from a Workspace (Owner only) with optional Task reassignment. */
export function useRemoveWorkspaceMember(
  api: WorkspacesApi,
): UseMutationResult<RemoveWorkspaceMemberOutput, Error, RemoveWorkspaceMemberInput> {
  const queryClient = useQueryClient();
  return useMutation(
    api.utils.members.remove.mutationOptions({
      onSuccess: async (_result, input) => {
        queryClient.setQueryData<WorkspaceMember[]>(
          workspacesQueryKeys.members(api.origin, input.id),
          (list) => list?.filter((item) => item.accountId !== input.accountId),
        );
        await Promise.all([
          queryClient.invalidateQueries({
            queryKey: workspacesQueryKeys.members(api.origin, input.id),
          }),
          queryClient.invalidateQueries({
            queryKey: workspacesQueryKeys.invitations(api.origin, input.id),
          }),
          queryClient.invalidateQueries({
            queryKey: workspacesQueryKeys.memberEvents(api.origin, input.id),
          }),
          queryClient.invalidateQueries({
            queryKey: workspacesQueryKeys.detail(api.origin, input.id),
          }),
          queryClient.invalidateQueries({ queryKey: workspacesQueryKeys.list(api.origin) }),
        ]);
      },
    }),
  );
}

/** Leaves a Workspace voluntarily (Member or Guest; the Owner cannot leave). */
export function useLeaveWorkspace(
  api: WorkspacesApi,
): UseMutationResult<LeaveWorkspaceOutput, Error, LeaveWorkspaceInput> {
  const queryClient = useQueryClient();
  return useMutation(
    api.utils.leave.mutationOptions({
      onSuccess: (_result, input) => {
        queryClient.setQueryData<Workspace[]>(workspacesQueryKeys.list(api.origin), (list) =>
          list?.filter(({ id }) => id !== input.id),
        );
        queryClient.removeQueries({ queryKey: workspacesQueryKeys.detail(api.origin, input.id) });
        queryClient.removeQueries({ queryKey: workspacesQueryKeys.members(api.origin, input.id) });
        queryClient.removeQueries({
          queryKey: workspacesQueryKeys.inviteLink(api.origin, input.id),
        });
        secretsByClient.get(queryClient)?.delete(inviteLinkSecretKey(api.origin, input.id));
        // Not awaited: the caller navigates away from the Workspace as soon as the mutation resolves.
        void queryClient.invalidateQueries({ queryKey: workspacesQueryKeys.scope(api.origin) });
      },
    }),
  );
}

/** Accounts sharing at least one live Workspace with the signed-in Account, for Share popover suggestions (SIGO-587). */
export function useWorkspaceCollaborators(
  api: WorkspacesApi,
  options?: { readonly enabled?: boolean },
): UseQueryResult<WorkspaceCollaborator[]> {
  return useQuery({
    ...api.utils.collaborators.queryOptions({
      queryKey: workspacesQueryKeys.collaborators(api.origin),
    }),
    ...(options?.enabled !== undefined && { enabled: options.enabled }),
  });
}

/** Pending (non-expired) invitations for one Workspace; enable only when `workspace.canInvite` is true. */

export function useCreateWorkspace(
  api: WorkspacesApi,
): UseMutationResult<Workspace, Error, CreateWorkspaceInput> {
  const queryClient = useQueryClient();
  return useMutation(
    api.utils.create.mutationOptions({
      onSuccess: async (workspace) => {
        queryClient.setQueryData(workspacesQueryKeys.detail(api.origin, workspace.id), workspace);
        await queryClient.invalidateQueries({ queryKey: workspacesQueryKeys.list(api.origin) });
      },
    }),
  );
}

/**
 * Changes a Workspace's name, key, or color at the version the caller last saw. Success and `VERSION_CONFLICT` both
 * write the server's Workspace into the cache, so the UI shows the latest values instead of silently overwriting them.
 */
export function useUpdateWorkspace(
  api: WorkspacesApi,
): UseMutationResult<Workspace, Error, UpdateWorkspaceInput> {
  const queryClient = useQueryClient();
  return useMutation(
    api.utils.update.mutationOptions({
      onSuccess: (workspace) => rememberWorkspace(queryClient, api.origin, workspace),
      onError: (error) => rememberConflict(queryClient, api.origin, error),
    }),
  );
}

/** Workspaces the signed-in Account owns and deleted that can still be restored, most recently deleted first. */
export function useDeletedWorkspaces(api: WorkspacesApi): UseQueryResult<DeletedWorkspace[]> {
  return useQuery(
    api.utils.listDeleted.queryOptions({ queryKey: workspacesQueryKeys.deleted(api.origin) }),
  );
}

/**
 * Deletes a Workspace at the version the caller last saw. On success the Workspace leaves the cached list at once and joins
 * Recently deleted; a `VERSION_CONFLICT` writes the latest Workspace into the cache like an update conflict does.
 */
export function useDeleteWorkspace(
  api: WorkspacesApi,
): UseMutationResult<DeletedWorkspace, Error, DeleteWorkspaceInput> {
  const queryClient = useQueryClient();
  return useMutation(
    api.utils.delete.mutationOptions({
      onSuccess: (deleted) => {
        queryClient.setQueryData<Workspace[]>(workspacesQueryKeys.list(api.origin), (list) =>
          list?.filter(({ id }) => id !== deleted.id),
        );
        queryClient.setQueryData<DeletedWorkspace[]>(
          workspacesQueryKeys.deleted(api.origin),
          (list) => (list ? [deleted, ...list.filter(({ id }) => id !== deleted.id)] : undefined),
        );
        queryClient.removeQueries({ queryKey: workspacesQueryKeys.detail(api.origin, deleted.id) });
        // Not awaited: the caller navigates away from the deleted Workspace as soon as the mutation resolves.
        void queryClient.invalidateQueries({ queryKey: workspacesQueryKeys.scope(api.origin) });
      },
      onError: (error) => rememberConflict(queryClient, api.origin, error),
    }),
  );
}

/** Restores a deleted Workspace; it leaves Recently deleted and is back in the list for every member. */
export function useRestoreWorkspace(
  api: WorkspacesApi,
): UseMutationResult<Workspace, Error, { id: string }> {
  const queryClient = useQueryClient();
  return useMutation(
    api.utils.restore.mutationOptions({
      onSuccess: async (workspace) => {
        queryClient.setQueryData(workspacesQueryKeys.detail(api.origin, workspace.id), workspace);
        queryClient.setQueryData<DeletedWorkspace[]>(
          workspacesQueryKeys.deleted(api.origin),
          (list) => list?.filter(({ id }) => id !== workspace.id),
        );
        await queryClient.invalidateQueries({ queryKey: workspacesQueryKeys.scope(api.origin) });
      },
      onError: async () => {
        // An expired or purged Workspace no longer belongs in Recently deleted.
        await queryClient.invalidateQueries({ queryKey: workspacesQueryKeys.deleted(api.origin) });
      },
    }),
  );
}

/** Pending ownership transfer for a Workspace (Owner only), or null when none is pending. */
export function useWorkspaceTransfer(
  api: WorkspacesApi,
  id: string,
  options?: { readonly enabled?: boolean },
): UseQueryResult<WorkspaceOwnershipTransfer | null> {
  return useQuery({
    ...api.utils.transfer.get.queryOptions({
      input: { id },
      queryKey: workspacesQueryKeys.transfer(api.origin, id),
    }),
    refetchOnWindowFocus: "always",
    ...(options?.enabled !== undefined && { enabled: options.enabled }),
  });
}

/** Initiates an ownership transfer to an active Member (Owner only). */
export function useCreateWorkspaceTransfer(
  api: WorkspacesApi,
): UseMutationResult<WorkspaceOwnershipTransfer, Error, CreateWorkspaceTransferInput> {
  const queryClient = useQueryClient();
  return useMutation(
    api.utils.transfer.create.mutationOptions({
      onSuccess: async (transfer, variables) => {
        queryClient.setQueryData(workspacesQueryKeys.transfer(api.origin, variables.id), transfer);
        await queryClient.invalidateQueries({
          queryKey: workspacesQueryKeys.transfer(api.origin, variables.id),
        });
      },
    }),
  );
}

/** Cancels the Workspace's pending ownership transfer (Owner only). */
export function useCancelWorkspaceTransfer(
  api: WorkspacesApi,
): UseMutationResult<CancelWorkspaceTransferOutput, Error, CancelWorkspaceTransferInput> {
  const queryClient = useQueryClient();
  return useMutation(
    api.utils.transfer.cancel.mutationOptions({
      onSuccess: async (_data, variables) => {
        queryClient.setQueryData(workspacesQueryKeys.transfer(api.origin, variables.id), null);
        await queryClient.invalidateQueries({
          queryKey: workspacesQueryKeys.transfer(api.origin, variables.id),
        });
      },
    }),
  );
}

/** Accepts a pending ownership transfer addressed to the signed-in Member, swapping Owner and Member roles. */
export function useAcceptWorkspaceTransfer(
  api: WorkspacesApi,
): UseMutationResult<AcceptWorkspaceTransferOutput, Error, RespondWorkspaceTransferInput> {
  const queryClient = useQueryClient();
  return useMutation(
    api.utils.transfer.accept.mutationOptions({
      onSuccess: async ({ workspace }, variables) => {
        queryClient.setQueryData(workspacesQueryKeys.detail(api.origin, workspace.id), workspace);
        queryClient.setQueryData<Workspace[]>(workspacesQueryKeys.list(api.origin), (list) =>
          list?.map((item) => (item.id === workspace.id ? workspace : item)),
        );
        queryClient.setQueryData<WorkspaceInboxOutput>(
          workspacesQueryKeys.inbox(api.origin),
          (current) =>
            current && {
              ...current,
              items: current.items.filter(
                (item) =>
                  item.kind !== "ownership_transfer" ||
                  (item.id !== variables.transferId && item.workspace.id !== workspace.id),
              ),
            },
        );
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: workspacesQueryKeys.list(api.origin) }),
          queryClient.invalidateQueries({
            queryKey: workspacesQueryKeys.detail(api.origin, workspace.id),
          }),
          queryClient.invalidateQueries({
            queryKey: workspacesQueryKeys.members(api.origin, workspace.id),
          }),
          queryClient.invalidateQueries({
            queryKey: workspacesQueryKeys.memberEvents(api.origin, workspace.id),
          }),
          queryClient.invalidateQueries({
            queryKey: workspacesQueryKeys.transfer(api.origin, workspace.id),
          }),
          queryClient.invalidateQueries({ queryKey: workspacesQueryKeys.inbox(api.origin) }),
        ]);
      },
    }),
  );
}

/** Declines a pending ownership transfer addressed to the signed-in Member and removes it from Inbox. */
export function useDeclineWorkspaceTransfer(
  api: WorkspacesApi,
): UseMutationResult<DeclineWorkspaceTransferOutput, Error, RespondWorkspaceTransferInput> {
  const queryClient = useQueryClient();
  return useMutation(
    api.utils.transfer.decline.mutationOptions({
      onSuccess: async (_data, variables) => {
        queryClient.setQueryData<WorkspaceInboxOutput>(
          workspacesQueryKeys.inbox(api.origin),
          (current) =>
            current && {
              ...current,
              items: current.items.filter(
                (item) =>
                  item.kind !== "ownership_transfer" ||
                  (item.id !== variables.transferId && item.workspace.id !== variables.id),
              ),
            },
        );
        await queryClient.invalidateQueries({ queryKey: workspacesQueryKeys.inbox(api.origin) });
      },
    }),
  );
}
