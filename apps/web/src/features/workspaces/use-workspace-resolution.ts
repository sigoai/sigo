import { WORKSPACE_ERROR_CODES, type Workspace } from "@sigo/workspaces/contract";
import {
  workspaceErrorCode,
  useWorkspace,
  useWorkspaceMembers,
  useWorkspaces,
  type WorkspacesApi,
} from "@sigo/workspaces/headless";
import { useLocation } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useState } from "react";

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
    | {
        readonly workspace: Workspace;
        /** The address that led here, which the list may not know yet. */
        readonly address: string;
        /** The list had it. Only then is a list without it a reason to ask whether access is gone. */
        readonly listed: boolean;
      }
    | undefined
  >(undefined);
  const { list, hasCachedList } = useKnownWorkspaces(api, workspaces);

  const address = requested?.toLowerCase();
  const accountId = useBrowserAccountSession(new URL(api.origin)).data?.user.id;
  const landingId = useLocation({ select: ({ state }) => state.workspaceId });
  const recent = landingId ?? (accountId && readLastWorkspace({ origin: api.origin, accountId }));
  const named = address
    ? list.find((item) => item.address === address || item.formerAddresses?.includes(address))
    : undefined;
  const held =
    address && !named && tracked?.address === address
      ? list.find((item) => item.id === tracked.workspace.id)
      : undefined;
  // A landing from an invitation or notification needs the current list before choosing a fallback.
  const known = address
    ? (named ?? held)
    : (list.find((workspace) => workspace.id === recent) ??
      (landingId && workspaces.isFetching ? undefined : list[0]));
  const watching =
    tracked && (tracked.address === address || tracked.workspace.id === known?.id)
      ? tracked
      : undefined;
  const { lookup, offline } = useAddressLookup(api, !known && !watching ? address : undefined);
  const current =
    known ??
    (lookup.data?.kind === "member" && !offline ? lookup.data.workspace : undefined) ??
    watching?.workspace;
  const verification = useVerificationAccess();
  const openId = current?.id ?? watching?.workspace.id;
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
  if (current) {
    const ledHere = address ?? current.address;
    const listed = Boolean(known ?? (watching?.workspace.id === current.id && watching.listed));
    if (
      tracked?.workspace.id !== current.id ||
      tracked.workspace.name !== current.name ||
      tracked.workspace.address !== current.address ||
      tracked.address !== ledHere ||
      tracked.listed !== listed
    ) {
      setTracked({ workspace: current, address: ledHere, listed });
    }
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
      void workspaces.refetch({ cancelRefetch: false });
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [watchedId, detail, workspaces, pausedAccess]);

  // The address of the page comes from the list, which finds it again. A change that the detail saw first waits for it.
  const movedTo =
    known && detail.data?.id === known.id && detail.data.address !== known.address
      ? detail.data.address
      : undefined;
  const refreshList = useEffectEvent(() => void workspaces.refetch());
  useEffect(() => {
    if (movedTo) refreshList();
  }, [movedTo]);

  const detailNotFound =
    detail.isError &&
    (workspaceErrorCode(detail.error) === WORKSPACE_ERROR_CODES.notFound ||
      workspaceErrorCode(detail.error) === WORKSPACE_ERROR_CODES.memberPaused);
  // A list leaves out a Workspace whose members are being changed, so the Workspace itself has to confirm that it is gone.
  const trackedVanished = watching?.listed === true && workspaces.isSuccess && !known;
  const recheck = useEffectEvent(() => void detail.refetch());
  useEffect(() => {
    if (trackedVanished) recheck();
  }, [trackedVanished]);

  useEffect(() => {
    if ((pausedAccess || detailNotFound) && watchedId) {
      void eraseWorkspaceTaskStorage(api.origin, watchedId);
    }
  }, [pausedAccess, detailNotFound, watchedId, api.origin]);

  const missing = detailNotFound || (isForeignLink && lookup.data?.kind === "missing" && !offline);
  const checkingAccess = (missing || !current) && verification.isFetching && !verification.data;
  let target: "there" | "gone" | undefined;
  if (pausedAccess) target = "there";
  else if (missing && !checkingAccess) target = "gone";
  else if (current && workspaces.isSuccess && detail.isSuccess) target = "there";
  useRestoredFallback(target);

  // The list does not know the address of `held` yet: stay at the one that led here until it does.
  const pageAddress = held ? address : current?.address;
  const fresh = detail.data && detail.data.id === current?.id ? detail.data : current;
  const baseWorkspace =
    fresh && pageAddress && fresh.address !== pageAddress
      ? { ...fresh, address: pageAddress }
      : fresh;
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
    removed: detailNotFound,
    removedName: watching?.workspace.name ?? detail.data?.name ?? current?.name,
    clearTracked: () => setTracked(undefined),
    watchedId,
  };
}
