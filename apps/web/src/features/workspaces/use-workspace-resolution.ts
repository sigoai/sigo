import { WORKSPACE_ERROR_CODES } from "@sigo/workspaces/contract";
import {
  workspaceErrorCode,
  useWorkspace,
  useWorkspaceMembers,
  useWorkspaces,
  type WorkspacesApi,
} from "@sigo/workspaces/headless";
import { useLocation } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { useBrowserAccountSession } from "../account/account-session.ts";
import { eraseWorkspaceTaskStorage } from "../security/access-scopes.ts";
import { readLastWorkspace } from "../shell/last-location.ts";
import { useRestoredFallback } from "../shell/restore-location.ts";
import { useKnownMembers } from "./known-members.ts";
import { useKnownWorkspaces } from "./use-known-workspaces.ts";
import { useVerificationAccess } from "./workspace-lark-verification.tsx";
import { useAddressLookup } from "./workspaces-foreign-state.tsx";

/** Resolve the public address before mounting any resource or loading a Workspace by id. */
export function useWorkspaceResolution(api: WorkspacesApi, requested: string | undefined) {
  const workspaces = useWorkspaces(api);
  // Tracks the Workspace currently open in this view so a sudden removal (`NOT_FOUND`) still knows its name,
  // while voluntary delete/leave clears it so the view moves smoothly to the next Workspace.
  const [tracked, setTracked] = useState<
    { readonly id: string; readonly name: string; readonly address: string } | undefined
  >(undefined);
  const { list, hasCachedList } = useKnownWorkspaces(api, workspaces);

  const address = requested?.toLowerCase();
  const accountId = useBrowserAccountSession(new URL(api.origin)).data?.user.id;
  const landingId = useLocation({ select: ({ state }) => state.workspaceId });
  const recent = landingId ?? (accountId && readLastWorkspace({ origin: api.origin, accountId }));
  // A landing from an invitation or notification needs the current list before choosing a fallback.
  const known = address
    ? list.find((item) => item.address === address || item.formerAddresses?.includes(address))
    : (list.find((workspace) => workspace.id === recent) ??
      (landingId && workspaces.isFetching ? undefined : list[0]));
  const watching =
    tracked && (tracked.address === address || tracked.id === known?.id) ? tracked : undefined;
  const { lookup, offline } = useAddressLookup(api, !known && !watching ? address : undefined);
  const current =
    known ?? (lookup.data?.kind === "member" && !offline ? lookup.data.workspace : undefined);
  const verification = useVerificationAccess();
  const openId = current?.id ?? watching?.id;
  // The list leaves a paused Workspace out, so its address is known from here only. Someone who asked for no
  // Workspace and has no other one sees why theirs is away, not how to make the first.
  const access = verification.data?.find((item) => {
    if (openId) return item.id === openId;
    if (address) return item.address === address;
    if (landingId && (item.id === landingId || workspaces.isFetching)) return item.id === landingId;
    return workspaces.isSuccess && item.status === "paused";
  });
  const watchedId = openId ?? access?.id;
  const pausedAccess = access?.status === "paused";
  const isForeignLink = !!address && !current && !watching;
  if (
    current &&
    (tracked?.id !== current.id ||
      tracked.name !== current.name ||
      tracked.address !== current.address)
  ) {
    setTracked({ id: current.id, name: current.name, address: current.address });
  }

  const detail = useWorkspace(api, watchedId ?? "", {
    enabled: Boolean(watchedId) && !pausedAccess,
  });
  const membersQuery = useWorkspaceMembers(api, watchedId ?? "", {
    enabled: Boolean(watchedId) && !pausedAccess,
  });

  const members = useKnownMembers(api, watchedId, membersQuery);

  useEffect(() => {
    if (!watchedId || pausedAccess) return;
    // TanStack Query v5 only listens to `visibilitychange`; desktop/web window focus also refetches (ADR-0052).
    const onFocus = () => {
      void detail.refetch();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [watchedId, detail, pausedAccess]);

  const detailNotFound =
    detail.isError &&
    (workspaceErrorCode(detail.error) === WORKSPACE_ERROR_CODES.notFound ||
      workspaceErrorCode(detail.error) === WORKSPACE_ERROR_CODES.memberPaused);
  const trackedVanished = watching !== undefined && workspaces.isSuccess && !current;

  useEffect(() => {
    if ((pausedAccess || detailNotFound || trackedVanished) && watchedId) {
      void eraseWorkspaceTaskStorage(api.origin, watchedId);
    }
  }, [pausedAccess, detailNotFound, trackedVanished, watchedId, api.origin]);

  const missing =
    detailNotFound ||
    trackedVanished ||
    (isForeignLink && lookup.data?.kind === "missing" && !offline);
  const checkingAccess = (missing || !current) && verification.isFetching && !verification.data;
  let target: "there" | "gone" | undefined;
  if (pausedAccess) target = "there";
  else if (missing && !checkingAccess) target = "gone";
  else if (current && workspaces.isSuccess && detail.isSuccess) target = "there";
  useRestoredFallback(target);

  const baseWorkspace = detail.data && detail.data.id === current?.id ? detail.data : current;
  return {
    access,
    baseWorkspace,
    members,
    list,
    hasCachedList,
    workspaces,
    isForeignLink,
    lookup,
    offline,
    checkingAccess,
    removed: detailNotFound || trackedVanished,
    removedName: watching?.name ?? detail.data?.name ?? current?.name,
    clearTracked: () => setTracked(undefined),
    watchedId,
  };
}
