import {
  openCollabDocument,
  type CollabAwarenessUser,
  type CollabDocumentSession,
  type CollabSyncState,
} from "@sigo/collab/client";
import {
  COLLAB_MAX_STATE_BYTES,
  COLLAB_SIZE_WARNING_THRESHOLD_BYTES,
  COLLAB_TITLE_FRAGMENT_NAME,
  formatDocumentBodyRoomId,
  type CollabReadOnlyReason,
} from "@sigo/collab/schema";
import { documentsCollectionDescriptor } from "@sigo/documents/client";
import type { WorkspaceDocumentListItem } from "@sigo/documents/contract";
import type { WorkspaceMember } from "@sigo/workspaces/contract";
import type { WorkspaceSyncSession } from "@sigo/workspaces/headless";
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";

import { pickCollabPresenceColor } from "../tasks/task-attachments.ts";
import { DocumentCollabSurface } from "./document-collab-surface.tsx";
import { getPendingDocumentCreate } from "./document-create-tracker.ts";
import { DocumentEditorHeader } from "./document-editor-header.tsx";
import {
  createJoinOrderPresencePalette,
  projectRemoteCollaborators,
  type DocumentPresenceEntry,
  type JoinOrderPresencePalette,
} from "./document-presence.ts";
import { upsertWorkspaceDocumentSearchBody } from "./document-search-registry.ts";
import { DocumentSyncBanner } from "./document-sync-banner.tsx";
import { DocumentDeletedBanner } from "./document-trash-view.tsx";
import { displayDocumentTitle } from "./document-tree-model.ts";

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

const INITIAL_SYNC_STATE: CollabSyncState = {
  status: "connecting",
  pendingChangesCount: 0,
  syncError: null,
  saveError: null,
  size: {
    bytes: 0,
    maxBytes: COLLAB_MAX_STATE_BYTES,
    warningThresholdBytes: COLLAB_SIZE_WARNING_THRESHOLD_BYTES,
    status: "ok",
  },
};

interface ActiveDocSession {
  readonly session: CollabDocumentSession;
  readonly sessionKey: string;
  readonly palette: JoinOrderPresencePalette;
}

const LOCAL_TITLE_OVERLAY_PREFIX = "local-title:";
const CLOSE_SYNC_FLUSH_TIMEOUT_MS = 4_000;
const CLOSE_SYNC_SETTLE_DELAY_MS = 50;

async function closeSessionGracefully(
  session: CollabDocumentSession,
  pendingCreate: Promise<void> | undefined,
  hadLocalEdit: boolean,
  isOffline: boolean,
): Promise<void> {
  if (!hadLocalEdit || isOffline) {
    await session.destroy();
    return;
  }
  await session.flushPersistence();
  if (pendingCreate) {
    await pendingCreate;
  }
  session.setOnline(true);
  await Promise.race([
    session.synced.catch(() => undefined),
    new Promise<void>((resolve) => setTimeout(resolve, CLOSE_SYNC_FLUSH_TIMEOUT_MS)),
  ]);
  await new Promise<void>((resolve) => setTimeout(resolve, CLOSE_SYNC_SETTLE_DELAY_MS));
  await session.destroy();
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
  const scopeKey = `${workspaceId}:${roomId}:${serviceOrigin}`;
  const [trackedScopeKey, setTrackedScopeKey] = useState(scopeKey);
  const [active, setActive] = useState<ActiveDocSession | null>(null);
  const [sessionReadOnly, setSessionReadOnly] = useState(false);
  const [sessionReadOnlyReason, setSessionReadOnlyReason] = useState<CollabReadOnlyReason | null>(
    null,
  );
  const [syncState, setSyncState] = useState<CollabSyncState>(INITIAL_SYNC_STATE);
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
    setSyncState(INITIAL_SYNC_STATE);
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
  const localTitleOverlayRef = useRef<{
    readonly title: string;
    readonly baselineLastEditedAt: number | null;
  } | null>(null);

  const userName = currentUser.name.trim() || "Member";
  const userAccountId = currentUser.accountId;
  const userColor = pickCollabPresenceColor(userAccountId || userName);

  const readCurrentAwarenessUser = useEffectEvent((): CollabAwarenessUser | undefined => {
    if (readOnly) return undefined;
    return {
      name: userName,
      color: userColor,
      ...(userAccountId ? { accountId: userAccountId } : {}),
    };
  });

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
      const collection = syncSession.getCollection(documentsCollectionDescriptor);
      const overlayKey = `${LOCAL_TITLE_OVERLAY_PREFIX}${document.id}`;
      const pendingOverlay = localTitleOverlayRef.current;
      if (pendingOverlay) {
        // Keep the local title visible until `BodySettled` advances `lastEditedAt`, then step aside cleanly.
        collection.clearOptimistic(overlayKey);
        collection.applyOptimisticPatch(overlayKey, document.id, { title: pendingOverlay.title }, [
          { field: "lastEditedAt", op: "eq", value: pendingOverlay.baselineLastEditedAt },
        ]);
        const unsubscribe = collection.subscribe(() => {
          const row = collection.get(document.id);
          if (!row || row.lastEditedAt !== pendingOverlay.baselineLastEditedAt) {
            unsubscribe();
            collection.clearOptimistic(overlayKey);
          }
        });
      } else {
        collection.clearOptimistic(overlayKey);
      }
      if (openedSession) {
        void closeSessionGracefully(
          openedSession,
          pendingCreate,
          hadLocalEditRef.current,
          readCurrentOffline(),
        );
      }
    };
  }, [document.id, roomId, serviceOrigin, syncSession, workspaceId]);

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
    active.session.setLocalUser({
      name: userName,
      color: userColor,
      ...(userAccountId ? { accountId: userAccountId } : {}),
    });
  }, [active, readOnly, userAccountId, userColor, userName]);

  // Subscribe to session sync/save/size state and report pending changes to the Workspace bar.
  useEffect(() => {
    if (!active) return;
    const refresh = () => {
      const next = active.session.getSyncState();
      setSyncState(next);
      notifyPendingChanges(roomId, next.pendingChangesCount);
      if (next.size.bytes < next.size.maxBytes - 1024) {
        setSizeRejected(false);
      }
    };
    refresh();
    return active.session.subscribe(refresh);
  }, [active, roomId]);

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
    const collabSession = active.session;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const indexBody = () => {
      const latest = latestDocumentRef.current;
      const liveTitle = collabSession.getTitle().trim();
      upsertWorkspaceDocumentSearchBody(workspaceId, latest.id, collabSession.getPlainText(), {
        title: liveTitle.length > 0 ? liveTitle : latest.title,
        shortId: latest.shortId,
      });
    };
    indexBody();
    void collabSession.synced.then(indexBody).catch(() => undefined);
    const unsubscribe = collabSession.subscribe(() => {
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        indexBody();
      }, 300);
    });
    return () => {
      if (timer !== null) clearTimeout(timer);
      unsubscribe();
      indexBody();
    };
  }, [active, workspaceId]);

  const isDeleted = document.deletedAt !== null || sessionReadOnlyReason === "deleted";
  const effectiveReadOnly = readOnly || sessionReadOnly || isDeleted;
  const savePaused = syncState.saveError !== null;
  const activeAwarenessUser: CollabAwarenessUser | undefined =
    effectiveReadOnly || savePaused
      ? undefined
      : {
          name: userName,
          color: userColor,
          ...(userAccountId ? { accountId: userAccountId } : {}),
        };

  function handleRetrySync(): void {
    if (!active || retrying) return;
    setRetrying(true);
    void active.session.retrySync().finally(() => {
      setRetrying(false);
    });
  }

  function handleRetrySave(): void {
    if (!active || retrying) return;
    setRetrying(true);
    void active.session.retrySave().finally(() => {
      setRetrying(false);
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
    const collection = syncSession.getCollection(documentsCollectionDescriptor);
    const overlayKey = `${LOCAL_TITLE_OVERLAY_PREFIX}${document.id}`;
    collection.clearOptimistic(overlayKey);
    collection.applyOptimisticPatch(overlayKey, document.id, { title: trimmed });
  }

  function handleLocalBodyEdit(): void {
    hadLocalEditRef.current = true;
  }

  return (
    <section
      aria-label="Document editor"
      data-slot="document-editor"
      className="flex min-w-0 flex-1 flex-col"
    >
      <DocumentEditorHeader
        document={document}
        breadcrumb={breadcrumb}
        members={members}
        remotePresence={remotePresence}
        readOnly={effectiveReadOnly}
        now={clockNow}
        onSelectDocument={onSelectDocument}
      />

      {active ? (
        <DocumentCollabSurface
          key={`${active.sessionKey}:g${String(generationEpoch)}`}
          session={active.session}
          palette={active.palette}
          workspaceId={workspaceId}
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
              <DocumentSyncBanner
                isOffline={isOffline}
                isDesktop={isDesktop}
                pendingChangesCount={syncState.pendingChangesCount}
                syncError={syncState.syncError}
                saveError={syncState.saveError}
                size={syncState.size}
                sizeRejected={sizeRejected}
                retrying={retrying}
                onRetrySync={handleRetrySync}
                onRetrySave={handleRetrySave}
              />
              {bannerSlot}
            </>
          }
          afterBodySlot={afterBodySlot}
        />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col px-6 pt-5 pb-12" />
      )}
    </section>
  );
}
