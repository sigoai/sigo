import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";

import {
  type AcceptInvitationOutput,
  type CheckInvitationsInput,
  type CheckInvitationsOutput,
  type CreateInvitationsInput,
  type CreateInvitationsOutput,
  type DeclineInvitationOutput,
  type InvitationActionInput,
  type JoinInviteLinkInput,
  type JoinInviteLinkOutput,
  type PreviewInvitationOutput,
  type PreviewInviteLinkOutput,
  type ResetWorkspaceInviteLinkInput,
  type RespondInvitationInput,
  type RevokeInvitationOutput,
  type SetWorkspaceInviteLinkInput,
  type WorkspaceInboxOutput,
  type WorkspaceInvitation,
  type WorkspaceInviteLink,
} from "../contract.ts";
import { workspacesQueryKeys, type WorkspacesApi } from "./api.ts";
import { syncInviteLinkSecret } from "./invite-link-secrets.ts";

// Email invitation and reusable Invite link hooks.\n

export function useWorkspaceInvitations(
  api: WorkspacesApi,
  id: string,
  options?: { readonly enabled?: boolean },
): UseQueryResult<WorkspaceInvitation[]> {
  return useQuery({
    ...api.utils.invitations.list.queryOptions({
      input: { id },
      queryKey: workspacesQueryKeys.invitations(api.origin, id),
    }),
    refetchOnWindowFocus: "always",
    enabled: options?.enabled ?? true,
  });
}

/** Pre-checks whether invitee emails need to upgrade to join as `role` without sending invitations (ADR-0052). */
export function useCheckInvitations(
  api: WorkspacesApi,
): UseMutationResult<CheckInvitationsOutput, Error, CheckInvitationsInput> {
  return useMutation(api.utils.invitations.check.mutationOptions());
}

/** Sends email invitations for a Workspace and refreshes its Pending invitations list. */
export function useCreateInvitations(
  api: WorkspacesApi,
): UseMutationResult<CreateInvitationsOutput, Error, CreateInvitationsInput> {
  const queryClient = useQueryClient();
  return useMutation(
    api.utils.invitations.create.mutationOptions({
      onSuccess: async (_data, variables) => {
        await Promise.all([
          queryClient.invalidateQueries({
            queryKey: workspacesQueryKeys.invitations(api.origin, variables.id),
          }),
          queryClient.invalidateQueries({
            queryKey: workspacesQueryKeys.memberEvents(api.origin, variables.id),
          }),
        ]);
      },
    }),
  );
}

/** Revokes a pending invitation and removes it from the cached Pending list immediately. */
export function useRevokeInvitation(
  api: WorkspacesApi,
): UseMutationResult<RevokeInvitationOutput, Error, InvitationActionInput> {
  const queryClient = useQueryClient();
  return useMutation(
    api.utils.invitations.revoke.mutationOptions({
      onSuccess: async (_data, variables) => {
        queryClient.setQueryData<WorkspaceInvitation[]>(
          workspacesQueryKeys.invitations(api.origin, variables.id),
          (list) => list?.filter((item) => item.id !== variables.invitationId),
        );
        await queryClient.invalidateQueries({
          queryKey: workspacesQueryKeys.invitations(api.origin, variables.id),
        });
      },
    }),
  );
}

/** Resends a pending invitation (rotates token and extends expiry by 7 days). */
export function useResendInvitation(
  api: WorkspacesApi,
): UseMutationResult<WorkspaceInvitation, Error, InvitationActionInput> {
  const queryClient = useQueryClient();
  return useMutation(
    api.utils.invitations.resend.mutationOptions({
      onSuccess: async (updated, variables) => {
        queryClient.setQueryData<WorkspaceInvitation[]>(
          workspacesQueryKeys.invitations(api.origin, variables.id),
          (list) => list?.map((item) => (item.id === updated.id ? updated : item)),
        );
        await queryClient.invalidateQueries({
          queryKey: workspacesQueryKeys.invitations(api.origin, variables.id),
        });
      },
    }),
  );
}

/** Public invitation preview by secret token (works signed out or signed in). */
export function useInvitationPreview(
  api: WorkspacesApi,
  token: string,
  options?: { readonly enabled?: boolean },
): UseQueryResult<PreviewInvitationOutput> {
  return useQuery({
    ...api.utils.invitations.preview.queryOptions({
      input: { token },
      queryKey: workspacesQueryKeys.invitationPreview(api.origin, token),
    }),
    enabled: (options?.enabled ?? true) && token.length > 0,
    retry: false,
  });
}

/** Authenticated invitation preview by invitationId (used by IOSWorkspaceJoin opened from push or Inbox). */
export function useInvitationPreviewById(
  api: WorkspacesApi,
  invitationId: string,
  options?: { readonly enabled?: boolean },
): UseQueryResult<PreviewInvitationOutput> {
  return useQuery({
    ...api.utils.invitations.preview.queryOptions({
      input: { invitationId },
      queryKey: workspacesQueryKeys.invitationPreview(api.origin, `id:${invitationId}`),
    }),
    enabled: (options?.enabled ?? true) && invitationId.length > 0,
    retry: false,
  });
}

/** Workspace Invite link settings (Owner only); merges any session-minted token/URL still valid in memory. */
export function useWorkspaceInviteLink(
  api: WorkspacesApi,
  id: string,
  options?: { readonly enabled?: boolean },
): UseQueryResult<WorkspaceInviteLink> {
  const queryClient = useQueryClient();
  return useQuery({
    ...api.utils.inviteLink.get.queryOptions({
      input: { id },
      queryKey: workspacesQueryKeys.inviteLink(api.origin, id),
    }),
    select: (data) => syncInviteLinkSecret(queryClient, api.origin, id, data),
    refetchOnWindowFocus: "always",
    ...(options?.enabled !== undefined && { enabled: options.enabled }),
  });
}

/** Toggles a Workspace's Invite link on/off or updates its role and expiry (Owner only). */
export function useSetWorkspaceInviteLink(
  api: WorkspacesApi,
): UseMutationResult<WorkspaceInviteLink, Error, SetWorkspaceInviteLinkInput> {
  const queryClient = useQueryClient();
  return useMutation(
    api.utils.inviteLink.set.mutationOptions({
      onSuccess: (link, variables) => {
        const merged = syncInviteLinkSecret(queryClient, api.origin, variables.id, link);
        queryClient.setQueryData(workspacesQueryKeys.inviteLink(api.origin, variables.id), merged);
      },
    }),
  );
}

/** Rotates a Workspace's Invite link token so the previous link stops working immediately (Owner only). */
export function useResetWorkspaceInviteLink(
  api: WorkspacesApi,
): UseMutationResult<WorkspaceInviteLink, Error, ResetWorkspaceInviteLinkInput> {
  const queryClient = useQueryClient();
  return useMutation(
    api.utils.inviteLink.reset.mutationOptions({
      onSuccess: (link, variables) => {
        const merged = syncInviteLinkSecret(queryClient, api.origin, variables.id, link);
        queryClient.setQueryData(workspacesQueryKeys.inviteLink(api.origin, variables.id), merged);
      },
    }),
  );
}

/** Public Invite link preview by secret token (works signed out or signed in). */
export function useInviteLinkPreview(
  api: WorkspacesApi,
  token: string,
  options?: { readonly enabled?: boolean },
): UseQueryResult<PreviewInviteLinkOutput> {
  return useQuery({
    ...api.utils.inviteLink.preview.queryOptions({
      input: { token },
      queryKey: workspacesQueryKeys.inviteLinkPreview(api.origin, token),
    }),
    enabled: (options?.enabled ?? true) && token.length > 0,
    retry: false,
  });
}

/** Joins a Workspace via its reusable Invite link and refreshes the cached Workspace list and members. */
export function useJoinByInviteLink(
  api: WorkspacesApi,
): UseMutationResult<JoinInviteLinkOutput, Error, JoinInviteLinkInput> {
  const queryClient = useQueryClient();
  return useMutation(
    api.utils.inviteLink.join.mutationOptions({
      onSuccess: async ({ workspace }) => {
        queryClient.setQueryData(workspacesQueryKeys.detail(api.origin, workspace.id), workspace);
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: workspacesQueryKeys.list(api.origin) }),
          queryClient.invalidateQueries({
            queryKey: workspacesQueryKeys.members(api.origin, workspace.id),
          }),
          queryClient.invalidateQueries({ queryKey: workspacesQueryKeys.inbox(api.origin) }),
        ]);
      },
    }),
  );
}

/** Pending Access requests for one Workspace; enable only when `workspace.canInvite` is true. */

export function useAcceptInvitation(
  api: WorkspacesApi,
): UseMutationResult<AcceptInvitationOutput, Error, RespondInvitationInput> {
  const queryClient = useQueryClient();
  return useMutation(
    api.utils.invitations.accept.mutationOptions({
      onSuccess: async ({ workspace }, variables) => {
        queryClient.setQueryData(workspacesQueryKeys.detail(api.origin, workspace.id), workspace);
        queryClient.setQueryData<WorkspaceInboxOutput>(
          workspacesQueryKeys.inbox(api.origin),
          (current) =>
            current && {
              ...current,
              items: current.items.filter(
                (item) =>
                  item.kind !== "invitation" ||
                  (item.id !== variables.invitationId && item.workspace.id !== workspace.id),
              ),
            },
        );
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: workspacesQueryKeys.list(api.origin) }),
          queryClient.invalidateQueries({
            queryKey: workspacesQueryKeys.members(api.origin, workspace.id),
          }),
          queryClient.invalidateQueries({ queryKey: workspacesQueryKeys.inbox(api.origin) }),
        ]);
      },
    }),
  );
}

/** Declines a Workspace invitation silently without notifying the inviter and removes it from Inbox. */
export function useDeclineInvitation(
  api: WorkspacesApi,
): UseMutationResult<DeclineInvitationOutput, Error, RespondInvitationInput> {
  const queryClient = useQueryClient();
  return useMutation(
    api.utils.invitations.decline.mutationOptions({
      onSuccess: async (_data, variables) => {
        if (variables.invitationId) {
          queryClient.setQueryData<WorkspaceInboxOutput>(
            workspacesQueryKeys.inbox(api.origin),
            (current) =>
              current && {
                ...current,
                items: current.items.filter(
                  (item) => item.kind !== "invitation" || item.id !== variables.invitationId,
                ),
              },
          );
        }
        await queryClient.invalidateQueries({ queryKey: workspacesQueryKeys.inbox(api.origin) });
      },
    }),
  );
}

/** Creates a Workspace; on success the new Workspace is appended to the cached list and seeded as its own detail. */
