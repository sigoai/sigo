import { locateSelectionAnchor } from "@sigo/explainers/client";
import {
  explainerCommentsPath,
  explainerCommentsSchema,
  type ExplainerCommentCommand,
  type ExplainerShare,
  type SelectionAnchor,
  type SelectionLocation,
  type SelectionPage,
  type SelectionRect,
} from "@sigo/explainers/contract";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import type { useExplainerAccess } from "./explainer-availability.ts";
import { explainerSharingScope, requestExplainerSharing } from "./use-explainer-sharing.ts";

export type ExplainerCommentAudience = Pick<ExplainerShare, "workspaceId" | "entryId"> & {
  name: string;
};

export function useExplainerComments(
  access: ReturnType<typeof useExplainerAccess>,
  audience: ExplainerCommentAudience | undefined,
  version: number | undefined,
) {
  const key = [
    ...explainerSharingScope(access),
    "comments",
    audience?.workspaceId,
    audience?.entryId,
  ];
  const path = audience && explainerCommentsPath(audience.workspaceId, audience.entryId);
  const client = useQueryClient();
  const list = useQuery({
    queryKey: key,
    queryFn: async ({ signal }) => {
      if (!path) return null;
      const response = await requestExplainerSharing(access, path, signal);
      if ([401, 403, 404].includes(response.status)) return null;
      if (!response.ok) throw new Error("Could not open comments");
      return explainerCommentsSchema.parse(await response.json());
    },
    enabled: Boolean(path && access.enabled && version),
    gcTime: 0,
    retry: false,
    refetchInterval: 5_000,
    refetchOnMount: "always",
    refetchOnReconnect: "always",
  });
  const mutation = useMutation({
    mutationFn: async (command: ExplainerCommentCommand) => {
      if (!path) throw new Error("Comments are unavailable");
      const response = await requestExplainerSharing(access, path, undefined, command);
      if ([401, 404].includes(response.status)) {
        await client.invalidateQueries({ queryKey: explainerSharingScope(access) });
      }
      if (!response.ok) throw new Error("Could not update comments");
    },
    onSuccess: () => client.invalidateQueries({ queryKey: key }),
  });

  const authorized = Boolean(
    access.enabled &&
    audience &&
    version &&
    list.isSuccess &&
    list.data &&
    list.fetchStatus !== "paused",
  );
  const [draft, setDraft] = useState<{
    path: string;
    version: number;
    id: string;
    anchor: SelectionAnchor;
    rect: SelectionRect;
  }>();
  const activeDraft =
    authorized && draft?.version === version && draft?.path === path ? draft : undefined;
  if (draft && !activeDraft) setDraft(undefined);
  const items = authorized ? (list.data?.items ?? []) : [];

  return {
    items,
    authorized,
    failed: list.isError,
    pending: list.isPending,
    draft: activeDraft,
    start(anchor: SelectionAnchor, rect: SelectionRect) {
      if (!authorized || !path || !version) return;
      mutation.reset();
      setDraft({ path, version, id: crypto.randomUUID(), anchor, rect });
    },
    dismiss() {
      setDraft(undefined);
      mutation.reset();
    },
    move(rect: SelectionRect) {
      setDraft((value) => value && { ...value, rect });
    },
    create(text: string, onSuccess?: () => void) {
      if (!activeDraft) return;
      const { id, anchor, version } = activeDraft;
      mutation.mutate(
        { kind: "create", id, anchor, version, text },
        {
          onSuccess: () => {
            setDraft(undefined);
            onSuccess?.();
          },
        },
      );
    },
    mutation,
  };
}

export function locateExplainerComments(
  items: ReturnType<typeof useExplainerComments>["items"],
  model: SelectionPage | undefined,
  version: number,
): ReadonlyMap<string, SelectionLocation> | undefined {
  if (!model) return undefined;
  const marks = new Map<string, SelectionLocation>();
  for (const item of items) {
    const location = locateSelectionAnchor(item.anchor, model, item.version === version);
    if (location) marks.set(item.id, location);
  }
  return marks;
}
