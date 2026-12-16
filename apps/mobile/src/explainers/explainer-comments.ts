import {
  explainerCommentsPath,
  explainerCommentsSchema,
  type ExplainerCommentCommand,
} from "@sigo/explainers/contract";
import { queryKeys } from "@sigo/state/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { mobileExplainerRequest, type MobileExplainerAccess } from "./explainer-request.ts";

interface CommentTarget {
  id: string;
  workspaceId: string;
}

export function useMobileExplainerComments(
  access: MobileExplainerAccess,
  target: CommentTarget | undefined,
) {
  const key = queryKeys.service(
    access.service.origin,
    "explainer-comments",
    access.accountId,
    target?.workspaceId,
    target?.id,
  );
  const path = target && explainerCommentsPath(target.workspaceId, target.id);
  const client = useQueryClient();
  const list = useQuery({
    queryKey: key,
    enabled: !!path,
    gcTime: 0,
    retry: false,
    refetchInterval: path ? 5000 : false,
    queryFn: async ({ signal }) => {
      if (!path) return [];
      const response = await mobileExplainerRequest(access, path, { signal });
      if (!response.ok) throw new Error("Could not load comments.");
      return explainerCommentsSchema.parse(await response.json()).items;
    },
  });
  const change = useMutation({
    retry: false,
    mutationFn: async (payload: ExplainerCommentCommand) => {
      if (!path) throw new Error("Workspace discussion is unavailable.");
      const response = await mobileExplainerRequest(access, path, { payload });
      if (!response.ok) throw new Error("Could not save the comment. Refresh and try again.");
    },
    onSettled: () => client.invalidateQueries({ queryKey: key }),
  });
  return { list, change };
}
