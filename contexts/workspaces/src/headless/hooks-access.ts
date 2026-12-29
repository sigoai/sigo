import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";

import {
  type AccessRequestStatusOutput,
  type AccessRequestTarget,
  type ApproveAccessRequestInput,
  type ApproveAccessRequestOutput,
  type CreateAccessRequestInput,
  type CreateAccessRequestOutput,
  type DeclineAccessRequestInput,
  type DeclineAccessRequestOutput,
  type MarkNotificationReadInput,
  type MarkNotificationReadOutput,
  type WorkspaceAccessRequest,
  type WorkspaceInboxOutput,
  type WithdrawAccessRequestInput,
  type WithdrawAccessRequestOutput,
} from "../contract.ts";
import {
  DISABLED_INBOX_QUERY_KEY,
  EMPTY_WORKSPACE_INBOX,
  LIST_RETRIES,
  WORKSPACE_INBOX_POLL_INTERVAL_MS,
  accessRequestTargetKey,
  workspacesLoadProblem,
  workspacesQueryKeys,
  type WorkspacesApi,
} from "./api.ts";

// Access request and account Inbox hooks.\n

export function useWorkspaceAccessRequests(
  api: WorkspacesApi,
  id: string,
  options?: { readonly enabled?: boolean },
): UseQueryResult<WorkspaceAccessRequest[]> {
  return useQuery({
    ...api.utils.accessRequests.list.queryOptions({
      input: { id },
      queryKey: workspacesQueryKeys.accessRequests(api.origin, id),
    }),
    refetchOnWindowFocus: "always",
    enabled: options?.enabled ?? true,
  });
}

/** Non-disclosing status of the caller's own Access request for a linked resource. */
export function useAccessRequestStatus(
  api: WorkspacesApi,
  target: AccessRequestTarget,
  options?: { readonly enabled?: boolean },
): UseQueryResult<AccessRequestStatusOutput> {
  return useQuery({
    ...api.utils.accessRequests.status.queryOptions({
      input: { target },
      queryKey: workspacesQueryKeys.accessRequestStatus(api.origin, accessRequestTargetKey(target)),
    }),
    refetchOnWindowFocus: "always",
    enabled: options?.enabled ?? true,
    retry: false,
  });
}

/** Submits a non-member Access request for a linked Workspace resource. */
export function useCreateAccessRequest(
  api: WorkspacesApi,
): UseMutationResult<CreateAccessRequestOutput, Error, CreateAccessRequestInput> {
  const queryClient = useQueryClient();
  return useMutation(
    api.utils.accessRequests.create.mutationOptions({
      onSuccess: async (created, variables) => {
        const key = workspacesQueryKeys.accessRequestStatus(
          api.origin,
          accessRequestTargetKey(variables.target),
        );
        const next: AccessRequestStatusOutput = {
          status: "pending",
          id: created.id,
          createdAt: created.createdAt,
        };
        queryClient.setQueryData<AccessRequestStatusOutput>(key, next);
        await queryClient.invalidateQueries({ queryKey: key });
      },
    }),
  );
}

/** Withdraws the caller's own pending Access request. */
export function useWithdrawAccessRequest(
  api: WorkspacesApi,
): UseMutationResult<WithdrawAccessRequestOutput, Error, WithdrawAccessRequestInput> {
  const queryClient = useQueryClient();
  return useMutation(
    api.utils.accessRequests.withdraw.mutationOptions({
      onSuccess: async () => {
        await queryClient.invalidateQueries({
          queryKey: [...workspacesQueryKeys.scope(api.origin), "accessRequestStatus"],
        });
      },
    }),
  );
}

/** Approves a pending Access request, admitting the requester and updating Share, Members, and Inbox caches. */
export function useApproveAccessRequest(
  api: WorkspacesApi,
): UseMutationResult<ApproveAccessRequestOutput, Error, ApproveAccessRequestInput> {
  const queryClient = useQueryClient();
  return useMutation(
    api.utils.accessRequests.approve.mutationOptions({
      onSuccess: async (_data, variables) => {
        queryClient.setQueryData<WorkspaceAccessRequest[]>(
          workspacesQueryKeys.accessRequests(api.origin, variables.id),
          (list) => list?.filter((item) => item.id !== variables.requestId),
        );
        queryClient.setQueryData<WorkspaceInboxOutput>(
          workspacesQueryKeys.inbox(api.origin),
          (current) =>
            current && {
              ...current,
              items: current.items.filter(
                (item) => item.kind !== "access_request" || item.id !== variables.requestId,
              ),
            },
        );
        await Promise.all([
          queryClient.invalidateQueries({
            queryKey: workspacesQueryKeys.accessRequests(api.origin, variables.id),
          }),
          queryClient.invalidateQueries({
            queryKey: workspacesQueryKeys.members(api.origin, variables.id),
          }),
          queryClient.invalidateQueries({
            queryKey: workspacesQueryKeys.memberEvents(api.origin, variables.id),
          }),
          queryClient.invalidateQueries({
            queryKey: workspacesQueryKeys.detail(api.origin, variables.id),
          }),
          queryClient.invalidateQueries({ queryKey: workspacesQueryKeys.list(api.origin) }),
          queryClient.invalidateQueries({ queryKey: workspacesQueryKeys.inbox(api.origin) }),
        ]);
      },
    }),
  );
}

/** Declines a pending Access request and removes it from Share, Members, and Inbox caches. */
export function useDeclineAccessRequest(
  api: WorkspacesApi,
): UseMutationResult<DeclineAccessRequestOutput, Error, DeclineAccessRequestInput> {
  const queryClient = useQueryClient();
  return useMutation(
    api.utils.accessRequests.decline.mutationOptions({
      onSuccess: async (_data, variables) => {
        queryClient.setQueryData<WorkspaceAccessRequest[]>(
          workspacesQueryKeys.accessRequests(api.origin, variables.id),
          (list) => list?.filter((item) => item.id !== variables.requestId),
        );
        queryClient.setQueryData<WorkspaceInboxOutput>(
          workspacesQueryKeys.inbox(api.origin),
          (current) =>
            current && {
              ...current,
              items: current.items.filter(
                (item) => item.kind !== "access_request" || item.id !== variables.requestId,
              ),
            },
        );
        await Promise.all([
          queryClient.invalidateQueries({
            queryKey: workspacesQueryKeys.accessRequests(api.origin, variables.id),
          }),
          queryClient.invalidateQueries({ queryKey: workspacesQueryKeys.inbox(api.origin) }),
        ]);
      },
    }),
  );
}

/**
 * Account-level Workspace Inbox items (`Needs you`) and unread informational notifications (`Done`).
 * Refetches on window focus and polls every 60 seconds while enabled (ADR-0052, SIGO-586).
 */
export function useWorkspaceInbox(
  api: WorkspacesApi | undefined,
  options?: { readonly enabled?: boolean },
): UseQueryResult<WorkspaceInboxOutput> {
  const enabled = api !== undefined && (options?.enabled ?? true);
  return useQuery({
    ...(api
      ? api.utils.inbox.list.queryOptions({ queryKey: workspacesQueryKeys.inbox(api.origin) })
      : {
          queryKey: DISABLED_INBOX_QUERY_KEY,
          queryFn: (): Promise<WorkspaceInboxOutput> => Promise.resolve(EMPTY_WORKSPACE_INBOX),
        }),
    enabled,
    // Mobile enables this query on foreground, after focus has already fired.
    staleTime: 0,
    refetchOnWindowFocus: "always",
    refetchInterval: enabled ? WORKSPACE_INBOX_POLL_INTERVAL_MS : false,
    refetchIntervalInBackground: false,
    retry: (failures, error) =>
      workspacesLoadProblem(error) !== "unavailable" && failures < LIST_RETRIES,
  });
}

/** Marks one informational Workspace Inbox notification read, clearing it optimistically from `Done`. */
export function useMarkNotificationRead(
  api: WorkspacesApi,
): UseMutationResult<MarkNotificationReadOutput, Error, MarkNotificationReadInput> {
  const queryClient = useQueryClient();
  return useMutation(
    api.utils.inbox.markNotificationRead.mutationOptions({
      onMutate: async ({ notificationId }) => {
        const key = workspacesQueryKeys.inbox(api.origin);
        await queryClient.cancelQueries({ queryKey: key });
        const previous = queryClient.getQueryData<WorkspaceInboxOutput>(key);
        if (previous) {
          queryClient.setQueryData<WorkspaceInboxOutput>(key, {
            ...previous,
            notifications: previous.notifications.filter((item) => item.id !== notificationId),
          });
        }
        return { previous };
      },
      onError: (_error, _variables, context) => {
        if (context?.previous) {
          queryClient.setQueryData(workspacesQueryKeys.inbox(api.origin), context.previous);
        }
      },
      onSettled: async () => {
        await queryClient.invalidateQueries({ queryKey: workspacesQueryKeys.inbox(api.origin) });
      },
    }),
  );
}

/** Accepts a Workspace invitation by token or id and updates the cached Workspace list and Inbox. */
