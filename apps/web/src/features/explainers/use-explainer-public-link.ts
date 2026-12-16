import {
  publicLinkPath,
  publicLinkReviewSchema,
  publicLinkStateSchema,
  publicLinkStatusSchema,
  type ExplainerPublicRequestKey,
  type PublicLinkCommand,
  type PublicLinkStatus,
} from "@sigo/explainers/contract";
import { queryKeys } from "@sigo/state/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { canUseWebLease } from "../security/access-scopes.ts";
import type { useExplainerAccess } from "./explainer-availability.ts";

type Access = ReturnType<typeof useExplainerAccess>;

async function request(
  access: Access,
  id: string,
  signal?: AbortSignal,
  command?: PublicLinkCommand | { action: "decline"; requestId: string; version: number },
) {
  const { transport, lease } = access;
  if (!transport || !lease || !canUseWebLease(lease))
    throw new Error("Sign in to share Explainers");
  const response = await transport.fetch(
    new Request(new URL(publicLinkPath(id), transport.origin), {
      signal: signal ?? null,
      ...(command && {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(command),
      }),
    }),
  );
  if (signal?.aborted || !canUseWebLease(lease)) throw new Error("Sign in to share Explainers");
  return response;
}

function reviewFailure(response: Response): never {
  if (response.status === 403) throw new Error("Sign in again in Sigo to review this Explainer.");
  if (response.status === 409)
    throw new Error("This Request changed. Open Inbox to review the current Request.");
  throw new Error("Could not prepare the public preview");
}

export async function declineExplainerPublicRequest(
  access: Access,
  key: ExplainerPublicRequestKey,
) {
  const { id, requestId, version } = key;
  const response = await request(access, id, undefined, { action: "decline", requestId, version });
  if (!response.ok) reviewFailure(response);
}

export function useExplainerPublicLink(
  access: Access,
  id: string,
  requested?: ExplainerPublicRequestKey,
) {
  const binding = requested && { requestId: requested.requestId, version: requested.version };
  const client = useQueryClient();
  const queryKey = queryKeys.service(
    access.origin ?? "",
    "explainer-public-link",
    access.accountId ?? "",
    id,
  );
  const status = useQuery<PublicLinkStatus | null>({
    queryKey,
    enabled: access.enabled,
    retry: false,
    refetchInterval: (query) => (query.state.data ? 5000 : false),
    queryFn: async ({ signal }) => {
      const response = await request(access, id, signal);
      if (response.status === 404) return null;
      if (!response.ok) throw new Error("Could not check the public link");
      return publicLinkStatusSchema.parse(await response.json());
    },
  });
  const review = useMutation({
    mutationFn: async (author: boolean) => {
      const response = await request(access, id, undefined, {
        action: "review",
        author,
        request: binding,
      });
      if (!response.ok) reviewFailure(response);
      return publicLinkReviewSchema.parse(await response.json());
    },
  });
  const change = useMutation({
    mutationFn: async (command: Exclude<PublicLinkCommand, { action: "review" }>) => {
      const response = await request(
        access,
        id,
        undefined,
        command.action === "approve" ? { ...command, request: binding } : command,
      );
      if (response.status === 403) reviewFailure(response);
      if (response.status === 409)
        throw new Error("The Explainer changed. Review the latest version.");
      if (response.status === 422)
        throw new Error("Remove secrets before making this Explainer public.");
      if (!response.ok) throw new Error("Could not confirm the public link change.");
      return publicLinkStateSchema.nullable().parse(await response.json());
    },
    onSuccess: (link) =>
      client.setQueryData(
        queryKey,
        (current: typeof status.data) => current && { ...current, link },
      ),
    onSettled: () => client.invalidateQueries({ queryKey }),
  });
  return { id, status, review, change };
}
