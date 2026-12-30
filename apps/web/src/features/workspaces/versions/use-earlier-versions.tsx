import {
  CollabRevisionError,
  getCollabRevision,
  listCollabRevisions,
  nameCollabRevision,
  restoreCollabRevision,
  type CollabDocumentSession,
} from "@sigo/collab/client";
import { queryKeys } from "@sigo/state/react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { useWorkspaceTasksSession } from "../../tasks/workspace-tasks-sync-context.tsx";
import { EarlierVersions } from "./earlier-versions.tsx";
import { versionTime } from "./version-labels.ts";
import { VersionCard, VersionPreview } from "./version-preview.tsx";

function restoreBlock(room: CollabDocumentSession | null, desktop: boolean) {
  if (!room) return "Waiting for a connection. Try again when the text has loaded.";
  const { saveError, syncError, pendingChangesCount: n, status } = room.getSyncState();
  const device = desktop ? "computer" : "browser";
  if (saveError)
    return saveError.code === "quota_exceeded"
      ? `This ${device} has no space left. Make room, then restore.`
      : `This ${device} could not save your changes. Try again before restoring.`;
  if (n)
    return `${String(n)} ${n === 1 ? "change is" : "changes are"} only ${desktop ? "on this computer" : "in this browser"}. Send ${n === 1 ? "it" : "them"} first, then restore.`;
  if (syncError || status !== "synced" || room.isReadOnly())
    return "The text could not sync. Try again before restoring.";
  return null;
}

type Restore = { id: string; undo: boolean };
function failure(error: Error, undo: boolean) {
  if (!(error instanceof CollabRevisionError) || error.status >= 500 || error.status === 408)
    return (undo ? "Undo" : "Restore") + " was not confirmed. Check the text before trying again.";
  if (undo) return "Not undone. What was there before is still in the list.";
  if (error.status === 413)
    return "Not restored. The text would be over the 512 KB limit. Remove some content from it now, then restore again.";
  if (error.status === 404)
    return "This version is no longer kept. Choose another one from the list.";
  if (error.status === 403) return "Not restored. Ask a member to restore it.";
  return "Not restored. The text is as it was.";
}

function loadFailure(error: Error) {
  if (!(error instanceof CollabRevisionError))
    return "Sigo could not reach the service. Check your connection.";
  if (error.status === 401) return "Your session expired. Sign in again.";
  if (error.status === 403) return "You no longer have access. Ask a Workspace owner for access.";
  if (error.status === 404) return "This text is no longer available. Check the trash.";
  return "The service could not load these versions. Try again in a moment.";
}

export function useEarlierVersions(
  roomId: string,
  current: { at: number; authorId: string | null },
  now: number,
) {
  const {
    workspace,
    serviceOrigin,
    getAuthToken,
    members,
    isDesktop,
    isOffline,
    canMutate,
    syncStatus,
    session,
  } = useWorkspaceTasksSession();
  const recoveryGeneration = session.getRecoveryGeneration?.() ?? 1;
  const api = {
    recoveryGeneration,
    serviceOrigin,
    workspaceId: workspace.id,
    roomId,
    getToken: getAuthToken,
  };
  const queryClient = useQueryClient();
  const key = queryKeys.service(
    serviceOrigin,
    "workspaces",
    workspace.id,
    "collab-rooms",
    roomId,
    "revisions",
    String(recoveryGeneration),
  );
  const [open, setOpen] = useState(false);
  const [overlay, setOverlay] = useState(false);
  const [selected, select] = useState<string | null>(null);
  const [room, setRoom] = useState<CollabDocumentSession | null>(null);
  const [notice, setNotice] = useState<{ message: string; undoId: string | null } | null>(null);
  const [blocked, setBlocked] = useState<string | null>(() => restoreBlock(null, isDesktop));
  useEffect(() => {
    const refresh = () => setBlocked(restoreBlock(room, isDesktop));
    refresh();
    return room?.subscribe(refresh);
  }, [room, isDesktop]);
  const disabled = isOffline
    ? "You are offline. You can restore it when you are online again."
    : (blocked ??
      (syncStatus === "error" || syncStatus === "service-behind"
        ? "The workspace could not sync. Try again before restoring."
        : null));
  const list = useInfiniteQuery({
    queryKey: key,
    initialPageParam: null as number | null,
    queryFn: ({ signal, pageParam }) =>
      listCollabRevisions({ ...api, signal, ...(pageParam !== null && { before: pageParam }) }),
    getNextPageParam: (page) => page.nextCursor,
    enabled: open && !isOffline,
    retry: false,
    staleTime: 0,
  });
  const versions = list.data?.pages.flatMap((p) => p.revisions) ?? [];
  const index = versions.findIndex((v) => v.id === selected);
  const previousId = index < 0 ? undefined : versions[index + 1]?.id;
  const atBoundary = index >= 0 && !previousId && list.hasNextPage;
  const { fetchNextPage, isFetching, isFetchNextPageError } = list;
  useEffect(() => {
    if (open && !isOffline && atBoundary && !isFetching && !isFetchNextPageError)
      void fetchNextPage();
  }, [open, isOffline, atBoundary, isFetching, isFetchNextPageError, fetchNextPage]);
  const previous = useQuery({
    queryKey: [...key, previousId],
    queryFn: ({ signal }) => getCollabRevision({ ...api, signal, revisionId: previousId! }),
    enabled: open && !isOffline && !!previousId,
    retry: false,
  });
  const { refetch } = list;
  useEffect(() => {
    if (open && !isOffline) return room?.subscribeRevisions(() => void refetch());
  }, [room, open, isOffline, refetch]);
  const naming = useMutation({
    mutationFn: ({ revisionId, name }: { revisionId: string | null; name: string }) =>
      nameCollabRevision({ ...api, revisionId, name }),
    networkMode: "always",
    retry: false,
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: key, exact: true }),
  });
  async function nameVersion(revisionId: string | null, name: string) {
    if (isOffline) return "You are offline. Reconnect and retry.";
    if (revisionId === null && disabled) return "Wait for the text to sync, then retry.";
    try {
      await naming.mutateAsync({ revisionId, name });
      return null;
    } catch (error) {
      if (error instanceof CollabRevisionError) {
        if (error.status === 403) return "Not saved. Ask a member to name it.";
        if (error.status === 404) return "No version found. Try another one.";
        if (error.status === 426) return "Update Sigo and try again.";
        if (error.status === 400) return "Use up to 80 characters.";
        return "Not saved. \u21b5 tries again.";
      }
      return "Check your connection and retry.";
    }
  }
  const detail = useQuery({
    queryKey: [...key, selected],
    queryFn: ({ signal }) => getCollabRevision({ ...api, signal, revisionId: selected! }),
    enabled: open && !isOffline && selected !== null,
    retry: false,
  });
  const restore = useMutation({
    mutationFn: ({ id }: Restore) => restoreCollabRevision({ ...api, revisionId: id }),
    retry: false,
    networkMode: "always",
    onSuccess: (result, { undo }) => {
      const when = detail.data ? versionTime(detail.data.createdAt, now).notice : "";
      select(null);
      setNotice({
        message: undo
          ? "The restore is undone"
          : result.undoRevisionId
            ? "Restored the version from " + when
            : "Nothing to restore. This version is the same as now.",
        undoId: undo ? null : result.undoRevisionId,
      });
      void queryClient.invalidateQueries({ queryKey: key, exact: true });
    },
    onError: (error) => {
      if (error instanceof CollabRevisionError && error.status === 404) void list.refetch();
    },
  });
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 10000);
    return () => clearTimeout(timer);
  }, [notice]);

  function choose(id: string | null) {
    if (restore.isPending) return;
    restore.reset();
    select(id);
    setNotice(null);
    setOverlay(false);
  }
  function changeOpen(next: boolean) {
    setOpen(next);
    setOverlay(next);
    if (!next) select(null);
  }
  function run(input: Restore) {
    if (!canMutate || disabled || restore.isPending) return;
    setNotice(null);
    restore.mutate(input);
  }
  const update =
    syncStatus === "upgrade-required" ||
    [list.error, detail.error, previous.error, restore.error, naming.error].some(
      (error) => error instanceof CollabRevisionError && error.status === 426,
    );

  const version = atBoundary || (previousId && !previous.data) ? undefined : detail.data;
  const error = !update && restore.error ? failure(restore.error, restore.variables.undo) : null;
  const preview =
    open && selected && !update ? (
      <VersionPreview
        key={selected}
        revision={version}
        previous={previous.data}
        serviceOrigin={serviceOrigin}
        getToken={getAuthToken}
        failed={
          detail.isError ||
          isOffline ||
          (atBoundary && list.isFetchNextPageError) ||
          previous.isError
        }
        retry={() => {
          if (detail.isError) void detail.refetch();
          if (atBoundary) void list.fetchNextPage();
          if (previous.error instanceof CollabRevisionError && previous.error.status === 404)
            void list.refetch();
          else if (previous.isError) void previous.refetch();
        }}
        back={() => choose(null)}
      />
    ) : null;
  const card = (
    <VersionCard
      version={preview ? version : undefined}
      now={now}
      members={members}
      canMutate={canMutate}
      blocked={disabled}
      pending={restore.isPending}
      error={error}
      notice={notice}
      dismiss={() => {
        restore.reset();
        setNotice(null);
      }}
      undo={(id) => run({ id, undo: true })}
      restore={() => {
        if (version) run({ id: version.id, undo: false });
      }}
      retry={restore.isError && !update ? () => run(restore.variables) : undefined}
      retrySync={
        isOffline
          ? undefined
          : () => {
              if (room?.getSaveError()) void room.retrySave();
              else if (blocked) void room?.retrySync();
              else session.reconnect();
            }
      }
      back={() => choose(null)}
    />
  );
  function panel(narrow: boolean, close: () => void) {
    if (narrow && !overlay && !update) return null;
    return (
      <>
        {narrow && (
          <button
            type="button"
            aria-label="Hide versions list"
            className="absolute inset-0 z-10 border-0 bg-surface-pane/62"
            onClick={() => (selected ? setOverlay(false) : close())}
          />
        )}
        <EarlierVersions
          versions={versions}
          selected={selected}
          members={members}
          now={now}
          current={{
            ...current,
            authorId: current.authorId ?? versions[0]?.editors.at(-1)?.accountId ?? null,
          }}
          state={
            update
              ? "update"
              : isOffline
                ? "offline"
                : list.isFetchNextPageError
                  ? "more-failed"
                  : list.isError
                    ? "failed"
                    : list.isPending
                      ? "loading"
                      : list.isFetchingNextPage
                        ? "more"
                        : "ready"
          }
          failureReason={list.error ? loadFailure(list.error) : null}
          narrow={narrow}
          onName={canMutate ? nameVersion : undefined}
          onSelect={choose}
          onClose={close}
          onRetry={() => {
            if (list.isFetchNextPageError) void list.fetchNextPage();
            else void list.refetch();
          }}
          loadMore={
            list.hasNextPage && !list.isFetching ? () => void list.fetchNextPage() : undefined
          }
        />
      </>
    );
  }
  return {
    open,
    panel,
    preview,
    card,
    changeOpen,
    setRoom,
    showList: () => setOverlay(true),
    selected: preview ? version : undefined,
  };
}
