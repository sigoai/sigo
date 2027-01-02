import {
  hasLocalCollabDocument,
  openCollabDocument,
  type CollabAwarenessUser,
  type CollabDocumentSession,
  type CollabSessionError,
} from "@sigo/collab/client";
import { formatTaskDescriptionRoomId } from "@sigo/collab/schema";
import type { TaskRow } from "@sigo/tasks/contract";
import { CloudOff } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

import { pickCollabPresenceColor } from "./task-attachments.ts";
import {
  sizeLimitWarningFor,
  type CollabTiptapSurfaceProps,
} from "./task-collab-description-helpers.ts";
import type { PendingAttachmentUpload } from "./task-collab-image.tsx";
import { CollabTiptapSurface } from "./task-collab-tiptap-surface.tsx";
import { TaskDescriptionSection } from "./task-description-section.tsx";
import { useCollabScope } from "./use-collab-scope.ts";

// Live Yjs + Tiptap 3 collaborative description editor matching DeskTaskDetail
// (`co-editing`, `slash`, `uploading`, `history`, `guest`; Decision 0075, 0124; ADR-0060; SIGO-655).
// All Yjs / awareness / IndexedDB internals remain quarantined inside `@sigo/collab/client`.

export interface TaskCollabDescriptionEditorProps extends Pick<
  CollabTiptapSurfaceProps,
  "answer" | "onChecklistStand"
> {
  readonly workspaceId: string;
  readonly serviceOrigin: string;
  readonly task: TaskRow;
  readonly onConvertSelection?: CollabTiptapSurfaceProps["onConvertSelection"];
  readonly isClosedTask: boolean;
  readonly isOffline: boolean;
  readonly readOnly: boolean;
  readonly getToken: () => Promise<string>;
  readonly currentUser?: { readonly accountId: string | null; readonly name: string } | undefined;
  readonly preview?: import("react").ReactNode;
  readonly onSessionChange?: ((room: CollabDocumentSession | null) => void) | undefined;
  readonly onActiveRoomChange?: ((roomId: string, active: boolean) => void) | undefined;
  /** Optional externally provided collaboration session for unit tests and Gallery fixtures. */
  readonly sessionOverride?: CollabDocumentSession | undefined;
  /** Optional static uploading cards for Gallery / design-review verification. */
  readonly initialUploads?: readonly PendingAttachmentUpload[] | undefined;
  /** Optional initial slash menu visibility for Gallery / design-review verification. */
  readonly initialSlashOpen?: boolean | undefined;
}

type SessionGateState =
  | { readonly kind: "checking" }
  | { readonly kind: "offline-unavailable" }
  | {
      readonly kind: "ready";
      readonly session: CollabDocumentSession;
      readonly sessionKey: string;
    };

export function TaskCollabDescriptionEditor({
  task,
  isClosedTask,
  workspaceId,
  serviceOrigin,
  isOffline,
  readOnly,
  getToken,
  currentUser,
  onActiveRoomChange,
  onSessionChange,
  preview: versionPreview,
  sessionOverride,
  initialUploads,
  initialSlashOpen,
  onConvertSelection,
  answer,
  onChecklistStand,
}: TaskCollabDescriptionEditorProps) {
  const roomId = formatTaskDescriptionRoomId(task.id);
  const scope = useCollabScope(workspaceId);
  const scopeKey = `${scope}:${workspaceId}:${roomId}:${serviceOrigin}`;
  const [trackedScopeKey, setTrackedScopeKey] = useState(scopeKey);
  const [gate, setGate] = useState<SessionGateState>(() =>
    sessionOverride
      ? {
          kind: "ready",
          session: sessionOverride,
          sessionKey: `override:${workspaceId}:${roomId}`,
        }
      : { kind: "checking" },
  );
  const [sessionReadOnly, setSessionReadOnly] = useState(false);
  const [sizeLimitWarning, setSizeLimitWarning] = useState<string | null>(null);
  const [retryOnlineEpoch, setRetryOnlineEpoch] = useState(0);
  const [generationEpoch, setGenerationEpoch] = useState(0);

  if (scopeKey !== trackedScopeKey) {
    setTrackedScopeKey(scopeKey);
    setSizeLimitWarning(null);
    setSessionReadOnly(false);
    setGenerationEpoch(0);
    setGate(
      sessionOverride
        ? {
            kind: "ready",
            session: sessionOverride,
            sessionKey: `override:${workspaceId}:${roomId}`,
          }
        : { kind: "checking" },
    );
  }

  const userName = currentUser?.name?.trim() || "Member";
  const userAccountId = currentUser?.accountId ?? null;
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
  const notifyActiveRoom = useEffectEvent((activeRoomId: string, active: boolean) => {
    onActiveRoomChange?.(activeRoomId, active);
  });

  const handleCollabError = useEffectEvent((error: CollabSessionError) => {
    if (error.code === "size_limit_exceeded") {
      setSizeLimitWarning(sizeLimitWarningFor());
    }
  });

  const handleReadOnlyChange = useEffectEvent((nextReadOnly: boolean) => {
    setSessionReadOnly(nextReadOnly);
  });

  // Mount and manage the Yjs session for `(workspaceId, roomId)`.
  useEffect(() => {
    if (sessionOverride) return;

    let cancelled = false;
    let openedSession: CollabDocumentSession | null = null;
    notifyActiveRoom(roomId, true);

    async function mountSession(): Promise<void> {
      if (readCurrentOffline() && isClosedTask) {
        const cached = await hasLocalCollabDocument(workspaceId, roomId);
        if (cancelled) return;
        if (!cached && readCurrentOffline()) {
          setGate({ kind: "offline-unavailable" });
          return;
        }
      }

      const nextSession = openCollabDocument({
        workspaceId,
        roomId,
        serviceOrigin,
        getToken: () => getTokenStable(),
        user: readCurrentAwarenessUser(),
        online: !readCurrentOffline(),
        onError: (error) => {
          if (!cancelled) handleCollabError(error);
        },
        onReadOnlyChange: (nextReadOnly) => {
          if (!cancelled) handleReadOnlyChange(nextReadOnly);
        },
        onGenerationChange: (nextGeneration) => {
          if (!cancelled) setGenerationEpoch(nextGeneration);
        },
      });
      openedSession = nextSession;

      await nextSession.localReady;
      if (cancelled) {
        await nextSession.destroy();
        return;
      }

      const sessionKey = `live:${workspaceId}:${roomId}:${String(Date.now())}`;
      setGate({ kind: "ready", session: nextSession, sessionKey });
    }

    void mountSession();

    return () => {
      cancelled = true;
      notifyActiveRoom(roomId, false);
      if (openedSession) {
        void openedSession.destroy();
      }
    };
  }, [isClosedTask, retryOnlineEpoch, roomId, serviceOrigin, sessionOverride, workspaceId, scope]);

  // Synchronize online/offline state with an active session, or wake a previously blocked closed Task on reconnect.
  useEffect(() => {
    if (sessionOverride) return;
    if (gate.kind === "ready") {
      gate.session.setOnline(!isOffline);
      return;
    }
    if (!isOffline && gate.kind === "offline-unavailable") {
      const timer = setTimeout(() => {
        setRetryOnlineEpoch((n) => n + 1);
      }, 0);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [gate, isOffline, sessionOverride]);

  // Keep local awareness user updated when profile or role resolves after mount.
  useEffect(() => {
    if (gate.kind !== "ready" || readOnly) return;
    gate.session.setLocalUser({
      name: userName,
      color: userColor,
      ...(userAccountId ? { accountId: userAccountId } : {}),
    });
  }, [gate, readOnly, userAccountId, userColor, userName]);

  const effectiveReadOnly = readOnly || sessionReadOnly;
  const activeAwarenessUser: CollabAwarenessUser | undefined = effectiveReadOnly
    ? undefined
    : {
        name: userName,
        color: userColor,
        ...(userAccountId ? { accountId: userAccountId } : {}),
      };

  const activeSession = sessionOverride ?? (gate.kind === "ready" ? gate.session : null);
  useEffect(() => {
    onSessionChange?.(activeSession);
    return () => onSessionChange?.(null);
  }, [activeSession, onSessionChange]);
  if (versionPreview) return versionPreview;

  const preview = (
    <TaskDescriptionSection
      task={task}
      readOnly
      serviceOrigin={serviceOrigin}
      getToken={getToken}
      embedded={gate.kind === "offline-unavailable"}
      answer={answer}
    />
  );

  if (gate.kind === "offline-unavailable") {
    return (
      <section
        aria-label="Description"
        data-slot="task-description"
        className="relative flex flex-col gap-2.5"
      >
        <div
          role="status"
          data-slot="task-offline-closed-notice"
          className="inline-flex items-center gap-2 rounded-inner bg-fill-faint px-3 py-2 text-label text-fg-muted ring-1 ring-line-hair ring-inset"
        >
          <CloudOff aria-hidden="true" className="size-3.5 flex-none text-fg-subtle" />
          <span>
            Offline &middot; Open this closed Task online once before editing its description
            offline.
          </span>
        </div>
        {preview}
      </section>
    );
  }

  const baseSessionKey = sessionOverride
    ? `override:${workspaceId}:${roomId}`
    : gate.kind === "ready"
      ? gate.sessionKey
      : null;
  const activeSessionKey = baseSessionKey ? `${baseSessionKey}:g${String(generationEpoch)}` : null;

  if (!activeSession || !activeSessionKey) return preview;

  return (
    <CollabTiptapSurface
      key={activeSessionKey}
      onConvertSelection={onConvertSelection}
      session={activeSession}
      workspaceId={workspaceId}
      serviceOrigin={serviceOrigin}
      isOffline={isOffline}
      readOnly={effectiveReadOnly}
      getToken={getToken}
      awarenessUser={activeAwarenessUser}
      sizeLimitWarning={sizeLimitWarning}
      onSizeLimitWarningChange={setSizeLimitWarning}
      initialUploads={initialUploads}
      initialSlashOpen={initialSlashOpen}
      focusRestoreKey={`${workspaceId}:${roomId}:description`}
      answer={answer}
      onChecklistStand={onChecklistStand}
    />
  );
}
