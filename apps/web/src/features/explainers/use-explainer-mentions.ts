import { explainerMentionListSchema, explainerMentionsPath } from "@sigo/explainers/contract";
import { useWorkspaceSyncCollection, type WorkspaceSyncSession } from "@sigo/workspaces/headless";
import { useQuery } from "@tanstack/react-query";

import { useExplainerAccess } from "./explainer-availability.ts";
import { explainerShareCollection } from "./explainer-share-replica.ts";
import { explainerSharingScope, requestExplainerSharing } from "./use-explainer-sharing.ts";

export function useExplainerMentions(
  session: WorkspaceSyncSession,
  workspaceId: string,
  id: string | undefined,
  enabled: boolean,
) {
  const access = useExplainerAccess();
  const shares = useWorkspaceSyncCollection(session, explainerShareCollection);
  const canRead = Boolean(
    enabled &&
    workspaceId &&
    id !== "" &&
    access.enabled &&
    !["revoked", "closed"].includes(session.getStatus()),
  );
  const query = useQuery({
    queryKey: [
      ...explainerSharingScope(access),
      "mentions",
      workspaceId,
      id ?? "picker",
      shares.items.map(({ id, version, copyState }) => [id, version, copyState]),
    ],
    queryFn: async ({ signal }) => {
      const response = await requestExplainerSharing(
        access,
        explainerMentionsPath(workspaceId, id),
        signal,
      );
      if (response.status === 404) return [];
      if (!response.ok) throw new Error("Could not read Explainer mentions");
      return explainerMentionListSchema.parse(await response.json()).items;
    },
    enabled: canRead,
    gcTime: 0,
    refetchInterval: 5_000,
    refetchOnMount: "always",
    retry: false,
  });
  return { access, items: canRead && !query.isError ? query.data : undefined };
}
