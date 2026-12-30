import {
  openCollabDocument,
  type CollabAwarenessUser,
  type CollabDocumentSession,
  type CollabSyncState,
} from "@sigo/collab/client";
import {
  COLLAB_TITLE_FRAGMENT_NAME,
  formatDocumentBodyRoomId,
  type CollabReadOnlyReason,
} from "@sigo/collab/schema";
import type { WorkspaceDocumentListItem } from "@sigo/documents/contract";
import type { WorkspaceMember } from "@sigo/workspaces/contract";
import type { WorkspaceSyncSession } from "@sigo/workspaces/headless";
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";

import { pickCollabPresenceColor } from "../tasks/task-attachments.ts";
import { UnsentTaskComments } from "../tasks/unsent-task-comments.tsx";
import { useCollabScope } from "../tasks/use-collab-scope.ts";
import { useWorkspaceTasksSession } from "../tasks/workspace-tasks-sync-context.tsx";
import { DocumentCollabSurface } from "./document-collab-surface.tsx";
import { getPendingDocumentCreate } from "./document-create-tracker.ts";
import {
  INITIAL_DOCUMENT_SYNC_STATE,
  applyOptimisticDocumentTitle,
  buildDocumentAwarenessUser,
  closeDocumentSessionGracefully,
  countPendingDocumentChanges,
  finalizeLocalTitleOverlay,
  subscribeDocumentSearchIndex,
  type LocalTitleOverlay,
} from "./document-editor-helpers.ts";
import {
  markDocumentOfflineDownloadComplete,
  recordDocumentOpenedOffline,
} from "./document-offline-manager.ts";
import {
  createJoinOrderPresencePalette,
  projectRemoteCollaborators,
  type DocumentPresenceEntry,
  type JoinOrderPresencePalette,
} from "./document-presence.ts";
import { DocumentSyncBanner } from "./document-sync-banner.tsx";
import { DocumentDeletedBanner } from "./document-trash-view.tsx";
import { displayDocumentTitle } from "./document-tree-model.ts";
import { DocumentVersions } from "./document-versions.tsx";

// Manages the live `CollabDocumentSession` for one open Document, local optimistic title projection
// (`local-title:<docId>`), remote presence subscription, and header + body composition (ADR-0069).

export interface DocumentEditorProps {
  readonly workspaceId: string;
  readonly serviceOrigin: string;
  readonly syncSession: WorkspaceSyncSession;
  readonly document: WorkspaceDocumentListItem;
  readonly breadcrumb: readonly WorkspaceDocumentListItem[];
  readonly members: readonly WorkspaceMember[];
  readonly currentUser: { readonly accountId: string | null; readonly name: string };
  readonly isOffline: boolean;
  readonly isDesktop?: boolean | undefined;
  readonly readOnly: boolean;
  readonly autoFocusTitle: boolean;
  readonly focusTitleNonce?: number | undefined;
  readonly onOpenIconPicker?: (() => void) | undefined;
  readonly getToken: () => Promise<string>;
  readonly onSelectDocument: (document: WorkspaceDocumentListItem) => void;
  readonly onActiveRoomChange?: ((roomId: string, active: boolean) => void) | undefined;
  readonly deleteRootDocument?: WorkspaceDocumentListItem | undefined;
  readonly canRestoreDeleted?: boolean | undefined;
  readonly onRestoreDeleted?: ((document: WorkspaceDocumentListItem) => void) | undefined;
  readonly onPendingChangesChange?: ((roomId: string, count: number) => void) | undefined;
  readonly bannerSlot?: ReactNode;
  readonly afterBodySlot?: ReactNode;
}

interface ActiveDocSession {
  readonly session: CollabDocumentSession;
  readonly sessionKey: string;
  readonly palette: JoinOrderPresencePalette;
}

export function DocumentEditor({
  workspaceId,
  serviceOrigin,
  syncSession,
  document,
  breadcrumb,
  members,
  currentUser,
  isOffline,
  isDesktop = false,
  readOnly,
  autoFocusTitle,
  focusTitleNonce,
  onOpenIconPicker,
  getToken,
  onSelectDocument,
  onActiveRoomChange,
  deleteRootDocument,
  canRestoreDeleted,
  onRestoreDeleted,
  onPendingChangesChange,
  bannerSlot,
  afterBodySlot,
}: DocumentEditorProps) {
  const roomId = formatDocumentBodyRoomId(document.id);
  const scope = useCollabScope(workspaceId);
  const scopeKey = `${scope}:${workspaceId}:${roomId}:${serviceOrigin}`;
  const [trackedScopeKey, setTrackedScopeKey] = useState(scopeKey);
  const [active, setActive] = useState<ActiveDocSession | null>(null);
  const [sessionReadOnly, setSessionReadOnly] = useState(false);
  const [sessionReadOnlyReason, setSessionReadOnlyReason] = useState<CollabReadOnlyReason | null>(
    null,
  );
  const [syncState, setSyncState] = useState<CollabSyncState>(INITIAL_DOCUMENT_SYNC_STATE);
  const [sizeRejected, setSizeRejected] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [remotePresence, setRemotePresence] = useState<readonly DocumentPresenceEntry[]>([]);
  const [generationEpoch, setGenerationEpoch] = useState(0);
  const [clockNow, setClockNow] = useState(() => Date.now());

  if (scopeKey !== trackedScopeKey) {
    setTrackedScopeKey(scopeKey);
    setActive(null);
    setSessionReadOnly(false);
    setSessionReadOnlyReason(null);
    setSyncState(INITIAL_DOCUMENT_SYNC_STATE);
    setSizeRejected(false);
    setRetrying(false);
    setRemotePresence([]);
    setGenerationEpoch(0);
  }

  const latestDocumentRef = useRef(document);
  useEffect(() => {
    latestDocumentRef.current = document;
  });

  const hadLocalEditRef = useRef(false);
  const localTitleOverlayRef = useRef<LocalTitleOverlay | null>(null);
  const activeSessionKeyRef = useRef<string | null>(null);

  useEffect(() => {
    activeSessionKeyRef.current = active?.sessionKey ?? null;
    return () => {
      activeSessionKeyRef.current = null;
    };
  }, [active]);

  const userName = currentUser.name.trim() || "Member";
  const userAccountId = currentUser.accountId;
  const userColor = pickCollabPresenceColor(userAccountId || userName);

  const readCurrentAwarenessUser = useEffectEvent((): CollabAwarenessUser | undefined =>
    readOnly ? undefined : buildDocumentAwarenessUser(userName, userColor, userAccountId),
  );

  const readCurrentOffline = useEffectEvent(() => isOffline);
  const getTokenStable = useEffectEvent(() => getToken());
  const notifyActiveRoom = useEffectEvent((activeRoomId: string, isActive: boolean) => {
    onActiveRoomChange?.(activeRoomId, isActive);
  });
  const notifyPendingChanges = useEffectEvent((activeRoomId: string, count: number) => {
    onPendingChangesChange?.(activeRoomId, count);
  });

  useEffect(() => {
    const timer = setInterval(() => setClockNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    let cancelled = false;
    let openedSession: CollabDocumentSession | null = null;
    hadLocalEditRef.current = false;
    localTitleOverlayRef.current = null;
    const palette = createJoinOrderPresencePalette();
    const pendingCreate = getPendingDocumentCreate(document.id);
    notifyActiveRoom(roomId, true);
    void recordDocumentOpenedOffline(workspaceId, document.id, {
      ...(pendingCreate && { markComplete: true, syncedAt: null }),
    });

    async function mountSession(): Promise<void> {
      const nextSession = openCollabDocument({
        workspaceId,
        roomId,
        serviceOrigin,
        getToken: () => getTokenStable(),
        extraUndoFields: [COLLAB_TITLE_FRAGMENT_NAME],
        user: readCurrentAwarenessUser(),
        online: !readCurrentOffline() && !pendingCreate,
        onReadOnlyChange: (nextReadOnly, reason) => {
          if (!cancelled) {
            setSessionReadOnly(nextReadOnly);
            setSessionReadOnlyReason(nextReadOnly ? (reason ?? null) : null);
          }
        },
        onGenerationChange: () => {
          if (!cancelled) setGenerationEpoch((epoch) => epoch + 1);
        },
      });
      openedSession = nextSession;

      if (pendingCreate) {
        void pendingCreate.then(() => {
          if (!cancelled && !readCurrentOffline()) {
            nextSession.setOnline(true);
          }
        });
      }

      void nextSession.synced
        .then(async () => {
          if (cancelled) return;
          const saved = await nextSession.flushPersistence();
          if (saved && !cancelled) {
            await markDocumentOfflineDownloadComplete(workspaceId, document.id);
          }
        })
        .catch(() => undefined);

      await nextSession.localReady;
      if (cancelled) {
        await nextSession.destroy();
        return;
      }

      const sessionKey = `doc:${workspaceId}:${roomId}:${String(Date.now())}`;
      setSyncState(nextSession.getSyncState());
      setActive({ session: nextSession, sessionKey, palette });
    }

    void mountSession();

    return () => {
      cancelled = true;
      notifyActiveRoom(roomId, false);
      notifyPendingChanges(roomId, 0);
      finalizeLocalTitleOverlay(syncSession, document.id, localTitleOverlayRef.current);
      if (openedSession) {
        void closeDocumentSessionGracefully(
          openedSession,
          pendingCreate,
          hadLocalEditRef.current,
          readCurrentOffline(),
        );
      }
    };
  }, [document.id, roomId, serviceOrigin, syncSession, workspaceId, scope]);

  // Synchronize online/offline state with the open Document session.
  useEffect(() => {
    if (!active) return;
    if (isOffline) {
      active.session.setOnline(false);
      return;
    }
    const pendingCreate = getPendingDocumentCreate(document.id);
    if (!pendingCreate) {
      active.session.setOnline(true);
      return;
    }
    let cancelled = false;
    void pendingCreate.then(() => {
      if (!cancelled) active.session.setOnline(true);
    });
    return () => {
      cancelled = true;
    };
  }, [active, document.id, isOffline]);

  // Keep local awareness user updated when profile resolves after mount.
  useEffect(() => {
    if (!active || readOnly) return;
    active.session.setLocalUser(buildDocumentAwarenessUser(userName, userColor, userAccountId));
  }, [active, readOnly, userAccountId, userColor, userName]);

  // Subscribe to session sync/save/size state and report pending changes to the Workspace bar.
  useEffect(() => {
    if (!active) return;
    const refresh = () => {
      const next = active.session.getSyncState();
      setSyncState(next);
      notifyPendingChanges(roomId, countPendingDocumentChanges(active.session, document.id));
      if (next.size.bytes < next.size.maxBytes - 1024) {
        setSizeRejected(false);
      }
    };
    refresh();
    return active.session.subscribe(refresh);
  }, [active, document.id, roomId]);

  // Subscribe to remote awareness changes and project header presence stack in join order.
  // Presence is hidden while offline, during sync errors, or when local saving is paused (Decision 0077).
  const hidePresence = isOffline || syncState.syncError !== null || syncState.saveError !== null;
  useEffect(() => {
    if (!active) return;
    const refresh = () => {
      if (hidePresence) {
        setRemotePresence([]);
        return;
      }
      setRemotePresence(
        projectRemoteCollaborators(active.session.getRemoteStates(), active.palette, userAccountId),
      );
    };
    refresh();
    return active.session.subscribeAwareness(refresh);
  }, [active, hidePresence, userAccountId]);

  // Incrementally sync open Document body plain text into this Workspace's local MiniSearch index.
  useEffect(() => {
    if (!active) return;
    return subscribeDocumentSearchIndex(
      workspaceId,
      active.session,
      () => latestDocumentRef.current,
    );
  }, [active, workspaceId]);

  const { commentDrafts } = useWorkspaceTasksSession();
  const isDeleted = document.deletedAt !== null || sessionReadOnlyReason === "deleted";
  const effectiveReadOnly = readOnly || sessionReadOnly || isDeleted;
  const savePaused = syncState.saveError !== null;
  const activeAwarenessUser: CollabAwarenessUser | undefined =
    effectiveReadOnly || savePaused
      ? undefined
      : buildDocumentAwarenessUser(userName, userColor, userAccountId);

  function runSessionRetry(action: (session: CollabDocumentSession) => Promise<unknown>): void {
    if (!active || retrying) return;
    const targetSessionKey = active.sessionKey;
    setRetrying(true);
    void action(active.session).finally(() => {
      if (activeSessionKeyRef.current === targetSessionKey) {
        setRetrying(false);
      }
    });
  }

  const deletedBanner = isDeleted ? (
    <DocumentDeletedBanner
      document={document}
      deleteRootDocument={deleteRootDocument}
      members={members}
      canRestore={canRestoreDeleted}
      onRestore={onRestoreDeleted}
    />
  ) : null;

  function handleLocalTitleEdit(nextTitle: string): void {
    const trimmed = nextTitle.trim().slice(0, 256);
    const current = latestDocumentRef.current;
    if (trimmed === current.title && !localTitleOverlayRef.current) return;
    hadLocalEditRef.current = true;
    const baselineLastEditedAt =
      localTitleOverlayRef.current?.baselineLastEditedAt ?? current.lastEditedAt;
    localTitleOverlayRef.current = { title: trimmed, baselineLastEditedAt };
    applyOptimisticDocumentTitle(syncSession, document.id, trimmed);
  }

  function handleLocalBodyEdit(): void {
    hadLocalEditRef.current = true;
  }

  return (
    <DocumentVersions
      key={scopeKey}
      commentScope={{
        workspaceId,
        serviceOrigin,
        accountId: currentUser.accountId ?? "",
        name: currentUser.name,
        sync: syncSession,
      }}
      roomId={roomId}
      session={active?.session ?? null}
      deleted={isDeleted}
      document={document}
      breadcrumb={breadcrumb}
      members={members}
      remotePresence={remotePresence}
      readOnly={effectiveReadOnly}
      now={clockNow}
      onSelectDocument={onSelectDocument}
    >
      {active ? (
        <DocumentCollabSurface
          key={`${active.sessionKey}:g${String(generationEpoch)}`}
          session={active.session}
          palette={active.palette}
          workspaceId={workspaceId}
          documentId={document.id}
          serviceOrigin={serviceOrigin}
          isOffline={isOffline}
          readOnly={effectiveReadOnly}
          paused={savePaused}
          title={displayDocumentTitle(document.title)}
          icon={document.icon}
          autoFocusTitle={autoFocusTitle}
          focusTitleNonce={focusTitleNonce}
          onOpenIconPicker={onOpenIconPicker}
          getToken={getToken}
          awarenessUser={activeAwarenessUser}
          onSizeLimitRejected={() => setSizeRejected(true)}
          onLocalTitleEdit={handleLocalTitleEdit}
          onLocalBodyEdit={handleLocalBodyEdit}
          bannerSlot={
            <>
              {deletedBanner}
              {isDeleted && <UnsentTaskComments drafts={commentDrafts} taskId={document.id} />}
              <DocumentSyncBanner
                isOffline={isOffline}
                isDesktop={isDesktop}
                pendingChangesCount={syncState.pendingChangesCount}
                syncError={syncState.syncError}
                saveError={syncState.saveError}
                size={syncState.size}
                sizeRejected={sizeRejected}
                retrying={retrying}
                onRetrySync={() => runSessionRetry((session) => session.retrySync())}
                onRetrySave={() => runSessionRetry((session) => session.retrySave())}
              />
              {bannerSlot}
            </>
          }
          afterBodySlot={afterBodySlot}
        />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col px-6 pt-5 pb-12" />
      )}
    </DocumentVersions>
  );
}
