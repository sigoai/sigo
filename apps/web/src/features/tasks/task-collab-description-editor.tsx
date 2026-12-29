import {
  hasLocalCollabDocument,
  openCollabDocument,
  type CollabAwarenessUser,
  type CollabDocumentSession,
  type CollabSessionError,
} from "@sigo/collab/client";
import {
  createCollabExtensions,
  formatProjectBriefRoomId,
  formatTaskDescriptionRoomId,
  type CollabRevisionDetail,
} from "@sigo/collab/schema";
import type { TaskRow } from "@sigo/tasks/contract";
import { EditorContent, useEditor } from "@tiptap/react";
import { CloudOff } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

import { withCollabBlockViews } from "../documents/collab-block-views.tsx";
import { pickCollabPresenceColor } from "./task-attachments.ts";
import { sizeLimitWarningFor } from "./task-collab-description-helpers.ts";
import type { PendingAttachmentUpload } from "./task-collab-image.tsx";
import { CollabTiptapSurface } from "./task-collab-tiptap-surface.tsx";
import { MarkdownPreview, TaskDescriptionSection } from "./task-description-section.tsx";

// Live Yjs + Tiptap 3 collaborative description editor matching DeskTaskDetail
// (`co-editing`, `slash`, `uploading`, `history`, `guest`; Decision 0075, 0124; ADR-0060; SIGO-655).
// All Yjs / awareness / IndexedDB internals remain quarantined inside `@sigo/collab/client`.

export interface TaskDescriptionHistoryPreview {
  readonly revision: CollabRevisionDetail;
  readonly authorsLabel: string;
  readonly dateLabel: string;
  readonly isCurrent: boolean;
  readonly restoring: boolean;
  readonly onRestore: () => void;
}

export interface TaskCollabDescriptionEditorProps {
  readonly workspaceId: string;
  readonly serviceOrigin: string;
  readonly task: TaskRow;
  readonly onConvertSelection?: import("./task-collab-description-helpers.ts").CollabTiptapSurfaceProps["onConvertSelection"];
  readonly isClosedTask: boolean;
  readonly isOffline: boolean;
  readonly readOnly: boolean;
  readonly getToken: () => Promise<string>;
  readonly currentUser?: { readonly accountId: string | null; readonly name: string } | undefined;
  readonly historyPreview?: TaskDescriptionHistoryPreview | null | undefined;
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
      readonly waitingForBrief: boolean;
    };

export function TaskCollabDescriptionEditor({
  task,
  isClosedTask,
  historyPreview,
  ...props
}: TaskCollabDescriptionEditorProps) {
  return (
    <CollabBodyEditor
      {...props}
      body={{ kind: "description", task, isClosedTask, historyPreview }}
    />
  );
}

type CollabBody =
  | {
      readonly kind: "description";
      readonly task: TaskRow;
      readonly isClosedTask: boolean;
      readonly historyPreview?: TaskDescriptionHistoryPreview | null | undefined;
    }
  | { readonly kind: "brief"; readonly projectId: string; readonly markdown: string };

type CollabBodyEditorProps = Omit<
  TaskCollabDescriptionEditorProps,
  "task" | "isClosedTask" | "historyPreview"
> & { readonly body: CollabBody };

export function CollabBodyEditor({
  workspaceId,
  serviceOrigin,
  body,
  isOffline,
  readOnly,
  getToken,
  currentUser,
  onActiveRoomChange,
  sessionOverride,
  initialUploads,
  initialSlashOpen,
  onConvertSelection,
}: CollabBodyEditorProps) {
  const isBrief = body.kind === "brief";
  const isClosedTask = body.kind === "description" && body.isClosedTask;
  const roomId =
    body.kind === "brief"
      ? formatProjectBriefRoomId(body.projectId)
      : formatTaskDescriptionRoomId(body.task.id);
  const scopeKey = `${workspaceId}:${roomId}:${serviceOrigin}`;
  const [trackedScopeKey, setTrackedScopeKey] = useState(scopeKey);
  const [gate, setGate] = useState<SessionGateState>(() =>
    sessionOverride
      ? {
          kind: "ready",
          session: sessionOverride,
          sessionKey: `override:${workspaceId}:${roomId}`,
          waitingForBrief: false,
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
            waitingForBrief: false,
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
  const hasBriefSnapshot = useEffectEvent(
    () => body.kind === "brief" && body.markdown.trim() !== "",
  );
  const getTokenStable = useEffectEvent(() => getToken());
  const notifyActiveRoom = useEffectEvent((activeRoomId: string, active: boolean) => {
    onActiveRoomChange?.(activeRoomId, active);
  });

  const handleCollabError = useEffectEvent((error: CollabSessionError) => {
    if (error.code === "size_limit_exceeded") {
      setSizeLimitWarning(sizeLimitWarningFor(isBrief));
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
      const hasSnapshot = hasBriefSnapshot();
      let waitingForBrief = false;
      if (hasSnapshot || (readCurrentOffline() && isClosedTask)) {
        const cached = await hasLocalCollabDocument(workspaceId, roomId);
        if (cancelled) return;
        if (!cached && readCurrentOffline()) {
          setGate({ kind: "offline-unavailable" });
          return;
        }
        waitingForBrief = hasSnapshot && !cached;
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
      setGate({ kind: "ready", session: nextSession, sessionKey, waitingForBrief });
      if (waitingForBrief) {
        // Keep the snapshot visible until the room has loaded its server-side seed.
        await nextSession.synced.then(
          () => {
            if (!cancelled)
              setGate({ kind: "ready", session: nextSession, sessionKey, waitingForBrief: false });
          },
          () => undefined,
        );
      }
    }

    void mountSession();

    return () => {
      cancelled = true;
      notifyActiveRoom(roomId, false);
      if (openedSession) {
        void openedSession.destroy();
      }
    };
  }, [isClosedTask, retryOnlineEpoch, roomId, serviceOrigin, sessionOverride, workspaceId]);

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

  // Historical Description revision preview mode (`DeskTaskDetail` `history` state).
  if (body.kind === "description" && body.historyPreview) {
    const { historyPreview } = body;
    return (
      <section
        aria-label="Description"
        data-slot="task-description"
        className="relative flex flex-col gap-2.5"
      >
        <div
          role="status"
          data-slot="task-history-preview-banner"
          className="flex items-center gap-2.5 rounded-inner bg-fill-regular py-2 pr-2 pl-3 text-body leading-5"
        >
          <span className="min-w-0 flex-1 text-fg-muted">
            Viewing revision {String(historyPreview.revision.revisionNumber)} by{" "}
            {historyPreview.authorsLabel}, {historyPreview.dateLabel}
          </span>
          {!effectiveReadOnly && !historyPreview.isCurrent && (
            <button
              type="button"
              disabled={historyPreview.restoring}
              onClick={historyPreview.onRestore}
              className="inline-flex h-7 flex-none cursor-pointer items-center rounded-capsule border-0 bg-fill-primary px-3 text-label font-semibold text-fg-on-primary outline-none hover:opacity-90 focus-visible:ring-2 focus-visible:ring-line-focus disabled:cursor-default disabled:opacity-60"
            >
              {historyPreview.restoring ? "Restoring..." : "Restore this version"}
            </button>
          )}
        </div>
        <RevisionPreview
          key={historyPreview.revision.id}
          revision={historyPreview.revision}
          serviceOrigin={serviceOrigin}
          getToken={getToken}
        />
      </section>
    );
  }

  const preview =
    body.kind === "description" ? (
      <TaskDescriptionSection
        task={body.task}
        readOnly
        serviceOrigin={serviceOrigin}
        getToken={getToken}
        embedded={gate.kind === "offline-unavailable"}
      />
    ) : (
      <div className="flex flex-col gap-3">
        <MarkdownPreview
          markdown={body.markdown}
          serviceOrigin={serviceOrigin}
          getToken={getToken}
        />
      </div>
    );

  const waitingForBrief = gate.kind === "ready" && gate.waitingForBrief;
  if (gate.kind === "offline-unavailable" || (waitingForBrief && isOffline)) {
    return (
      <section
        aria-label={isBrief ? "Brief preview" : "Description"}
        data-slot={isBrief ? undefined : "task-description"}
        className="relative flex flex-col gap-2.5"
      >
        <div
          role="status"
          data-slot={isBrief ? undefined : "task-offline-closed-notice"}
          className="inline-flex items-center gap-2 rounded-inner bg-fill-faint px-3 py-2 text-label text-fg-muted ring-1 ring-line-hair ring-inset"
        >
          <CloudOff aria-hidden="true" className="size-3.5 flex-none text-fg-subtle" />
          <span>
            Offline &middot;{" "}
            {isBrief
              ? "Open this brief online once before editing it offline."
              : "Open this closed Task online once before editing its description offline."}
          </span>
        </div>
        {preview}
      </section>
    );
  }

  const activeSession = sessionOverride ?? (gate.kind === "ready" ? gate.session : null);
  const baseSessionKey = sessionOverride
    ? `override:${workspaceId}:${roomId}`
    : gate.kind === "ready"
      ? gate.sessionKey
      : null;
  const activeSessionKey = baseSessionKey ? `${baseSessionKey}:g${String(generationEpoch)}` : null;

  if (!activeSession || !activeSessionKey || waitingForBrief) return preview;

  return (
    <CollabTiptapSurface
      key={activeSessionKey}
      isBrief={isBrief}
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
    />
  );
}

function RevisionPreview({
  revision,
  serviceOrigin,
  getToken,
}: Pick<TaskCollabDescriptionEditorProps, "serviceOrigin" | "getToken"> & {
  readonly revision: CollabRevisionDetail;
}) {
  const editor = useEditor({
    immediatelyRender: false,
    editable: false,
    content: revision.body,
    extensions: withCollabBlockViews(createCollabExtensions(), { serviceOrigin, getToken }),
    editorProps: { attributes: { role: "document", "aria-label": "Description preview" } },
  });
  return <EditorContent className="sigo-collab-editor" editor={editor} />;
}
