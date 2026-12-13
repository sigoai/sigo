import {
  createCollabBindingExtensions,
  hasLocalCollabDocument,
  openCollabDocument,
  type CollabAwarenessUser,
  type CollabDocumentSession,
  type CollabSessionError,
} from "@sigo/collab/client";
import {
  COLLAB_MAX_STATE_BYTES,
  createCollabExtensions,
  formatProjectBriefRoomId,
  formatTaskDescriptionRoomId,
  type CollabRevisionDetail,
} from "@sigo/collab/schema";
import type { TaskRow } from "@sigo/tasks/contract";
import type { Editor } from "@tiptap/core";
import { Placeholder } from "@tiptap/extensions";
import { EditorContent, useEditor } from "@tiptap/react";
import { AlertTriangle, CloudOff } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import {
  pickCollabPresenceColor,
  uploadWorkspaceAttachment,
  validateAttachmentFile,
} from "./task-attachments.ts";
import {
  TaskAttachmentUploadCard,
  withAuthenticatedCollabImages,
  type PendingAttachmentUpload,
} from "./task-collab-image.tsx";
import { MarkdownPreview, TaskDescriptionSection } from "./task-description-section.tsx";
import {
  applySlashBlockItem,
  filterSlashBlockItems,
  findActiveSlashCommand,
  TaskSlashMenu,
  type ActiveSlashCommand,
  type SlashBlockItem,
} from "./task-slash-menu.tsx";

// Live Yjs + Tiptap 3 collaborative description editor matching DeskTaskDetail
// (`co-editing`, `slash`, `uploading`, `history`, `guest`; Decision 0075, 0124; ADR-0060; SIGO-655).
// All Yjs / awareness / IndexedDB internals remain quarantined inside `@sigo/collab/client`.

function sizeLimitWarningFor(isBrief: boolean): string {
  const label = isBrief ? "Brief" : "Description";
  return `${label} reached the 512 KB limit. Remove some content before adding more.`;
}

const textEncoder = new TextEncoder();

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

function extractImageFiles(dataTransfer: DataTransfer | null | undefined): File[] {
  if (!dataTransfer) return [];
  const files: File[] = [];
  if (dataTransfer.files && dataTransfer.files.length > 0) {
    for (const file of Array.from(dataTransfer.files)) {
      if (file.type.startsWith("image/")) files.push(file);
    }
    return files;
  }
  if (dataTransfer.items) {
    for (const item of Array.from(dataTransfer.items)) {
      if (item.kind === "file" && item.type.startsWith("image/")) {
        const file = item.getAsFile();
        if (file) files.push(file);
      }
    }
  }
  return files;
}

function measureSlashMenuPosition(
  editor: Editor,
  container: HTMLDivElement | null,
  pos: number,
): { readonly top: number; readonly left: number } {
  if (!container) return { top: 32, left: 0 };
  try {
    const coords = editor.view.coordsAtPos(pos);
    const box = container.getBoundingClientRect();
    if (box.width === 0 && box.height === 0) {
      return { top: 32, left: 0 };
    }
    const top = Math.max(24, Math.round(coords.bottom - box.top + 6));
    const left = Math.max(
      0,
      Math.min(Math.round(coords.left - box.left), Math.max(0, box.width - 300)),
    );
    return { top, left };
  } catch {
    return { top: 32, left: 0 };
  }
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

  if (scopeKey !== trackedScopeKey) {
    setTrackedScopeKey(scopeKey);
    setSizeLimitWarning(null);
    setSessionReadOnly(false);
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
    const previewTask: TaskRow = {
      ...body.task,
      descriptionMarkdown: historyPreview.revision.markdown,
    };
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
              className="inline-flex h-7 flex-none cursor-pointer items-center rounded-capsule border-0 bg-accent px-3 text-label font-semibold text-fg-on-accent outline-none hover:opacity-90 focus-visible:ring-2 focus-visible:ring-line-focus disabled:cursor-default disabled:opacity-60"
            >
              {historyPreview.restoring ? "Restoring..." : "Restore this version"}
            </button>
          )}
        </div>
        <TaskDescriptionSection
          task={previewTask}
          readOnly
          serviceOrigin={serviceOrigin}
          getToken={getToken}
          embedded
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
  const activeSessionKey = sessionOverride
    ? `override:${workspaceId}:${roomId}`
    : gate.kind === "ready"
      ? gate.sessionKey
      : null;

  if (!activeSession || !activeSessionKey || waitingForBrief) return preview;

  return (
    <CollabTiptapSurface
      key={activeSessionKey}
      isBrief={isBrief}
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
    />
  );
}

interface CollabTiptapSurfaceProps {
  readonly isBrief: boolean;
  readonly session: CollabDocumentSession;
  readonly workspaceId: string;
  readonly serviceOrigin: string;
  readonly isOffline: boolean;
  readonly readOnly: boolean;
  readonly getToken: () => Promise<string>;
  readonly awarenessUser: CollabAwarenessUser | undefined;
  readonly sizeLimitWarning: string | null;
  readonly onSizeLimitWarningChange: (warning: string | null) => void;
  readonly initialUploads?: readonly PendingAttachmentUpload[] | undefined;
  readonly initialSlashOpen?: boolean | undefined;
}

function CollabTiptapSurface({
  isBrief,
  session,
  workspaceId,
  serviceOrigin,
  isOffline,
  readOnly,
  getToken,
  awarenessUser,
  sizeLimitWarning,
  onSizeLimitWarningChange,
  initialUploads,
  initialSlashOpen = false,
}: CollabTiptapSurfaceProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const uploadIdRef = useRef(1);
  const editorRef = useRef<Editor | null>(null);
  const slashStateRef = useRef<{
    readonly command: ActiveSlashCommand;
    readonly items: readonly SlashBlockItem[];
    readonly selectedIndex: number;
  } | null>(null);

  const [uploads, setUploads] = useState<readonly PendingAttachmentUpload[]>(
    () => initialUploads ?? [],
  );
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [slashCommand, setSlashCommand] = useState<ActiveSlashCommand | null>(
    initialSlashOpen ? { from: 0, to: 0, query: "" } : null,
  );
  const [slashSelectedIndex, setSlashSelectedIndex] = useState(0);
  const [slashPosition, setSlashPosition] = useState<{
    readonly top: number;
    readonly left: number;
  }>({ top: 32, left: 0 });

  function startImageUploads(files: readonly File[]) {
    if (readOnly || files.length === 0) return;
    if (isOffline) {
      setUploadError("Images can only be uploaded while online.");
      return;
    }
    setUploadError(null);

    for (const file of files) {
      const validationError = validateAttachmentFile(file);
      if (validationError) {
        setUploadError(validationError);
        continue;
      }
      const uploadId = `upload-${String(uploadIdRef.current)}`;
      uploadIdRef.current += 1;
      const filename = file.name || "pasted-image.png";

      setUploads((prev) => [...prev, { id: uploadId, filename, percent: 15 }]);

      void uploadWorkspaceAttachment({
        serviceOrigin,
        workspaceId,
        file,
        getToken: () => editorCallbacksRef.current.getToken(),
        onProgress: (percent) => {
          setUploads((prev) =>
            prev.map((item) => (item.id === uploadId ? { ...item, percent } : item)),
          );
        },
      })
        .then((uploaded) => {
          setUploads((prev) => prev.filter((item) => item.id !== uploadId));
          const currentEditor = editorRef.current;
          if (!currentEditor || currentEditor.isDestroyed) return;
          currentEditor
            .chain()
            .focus()
            .setImage({ src: uploaded.url, alt: uploaded.filename })
            .run();
        })
        .catch((error: unknown) => {
          setUploads((prev) => prev.filter((item) => item.id !== uploadId));
          setUploadError(error instanceof Error ? error.message : "Image upload failed.");
        });
    }
  }

  function handleSelectSlashItem(
    editor: Editor,
    command: ActiveSlashCommand,
    item: SlashBlockItem,
  ) {
    setSlashCommand(null);
    setSlashSelectedIndex(0);
    slashStateRef.current = null;
    applySlashBlockItem(editor, command, item.id, () => {
      fileInputRef.current?.click();
    });
  }

  function syncSlashMenu(editor: Editor) {
    if (readOnly) {
      setSlashCommand(null);
      slashStateRef.current = null;
      return;
    }
    const found = findActiveSlashCommand(editor);
    if (!found) {
      setSlashCommand(null);
      slashStateRef.current = null;
      return;
    }
    const items = filterSlashBlockItems(found.query);
    if (items.length === 0) {
      setSlashCommand(null);
      slashStateRef.current = null;
      return;
    }
    const nextIndex =
      slashStateRef.current && slashStateRef.current.command.from === found.from
        ? Math.min(slashStateRef.current.selectedIndex, items.length - 1)
        : 0;
    slashStateRef.current = { command: found, items, selectedIndex: nextIndex };
    setSlashCommand(found);
    setSlashSelectedIndex(nextIndex);
    setSlashPosition(measureSlashMenuPosition(editor, containerRef.current, found.to));
  }

  function handleEditorKeyDown(event: KeyboardEvent): boolean {
    const activeSlash = slashStateRef.current;
    if (!activeSlash || readOnly) return false;
    const { items, selectedIndex, command } = activeSlash;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      const next = (selectedIndex + 1) % items.length;
      slashStateRef.current = { command, items, selectedIndex: next };
      setSlashSelectedIndex(next);
      return true;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      const next = (selectedIndex - 1 + items.length) % items.length;
      slashStateRef.current = { command, items, selectedIndex: next };
      setSlashSelectedIndex(next);
      return true;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      const chosen = items[selectedIndex];
      if (chosen && editorRef.current) {
        handleSelectSlashItem(editorRef.current, command, chosen);
      }
      return true;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      setSlashCommand(null);
      slashStateRef.current = null;
      return true;
    }
    return false;
  }

  function handleEditorTextInput(text: string): boolean {
    if (readOnly) return true;
    const addedBytes = textEncoder.encode(text).byteLength;
    if (session.getStateByteLength() + addedBytes > COLLAB_MAX_STATE_BYTES) {
      onSizeLimitWarningChange(sizeLimitWarningFor(isBrief));
      return true;
    }
    return false;
  }

  function handleEditorPaste(event: ClipboardEvent): boolean {
    if (readOnly) return true;
    const imageFiles = extractImageFiles(event.clipboardData);
    if (imageFiles.length > 0) {
      event.preventDefault();
      startImageUploads(imageFiles);
      return true;
    }
    const pastedText = event.clipboardData?.getData("text/plain") ?? "";
    if (pastedText.length > 0) {
      const addedBytes = textEncoder.encode(pastedText).byteLength;
      if (session.getStateByteLength() + addedBytes > COLLAB_MAX_STATE_BYTES) {
        event.preventDefault();
        onSizeLimitWarningChange(sizeLimitWarningFor(isBrief));
        return true;
      }
    }
    return false;
  }

  function handleEditorDrop(event: DragEvent): boolean {
    if (readOnly) return true;
    const imageFiles = extractImageFiles(event.dataTransfer);
    if (imageFiles.length > 0) {
      event.preventDefault();
      startImageUploads(imageFiles);
      return true;
    }
    return false;
  }

  const editorCallbacksRef = useRef({
    getToken,
    syncSlashMenu,
    handleEditorKeyDown,
    handleEditorTextInput,
    handleEditorPaste,
    handleEditorDrop,
  });

  useEffect(() => {
    editorCallbacksRef.current = {
      getToken,
      syncSlashMenu,
      handleEditorKeyDown,
      handleEditorTextInput,
      handleEditorPaste,
      handleEditorDrop,
    };
  });

  // Monitor Yjs state byte length so client-side size cap warning stays accurate even offline.
  useEffect(() => {
    return session.subscribe(() => {
      const bytes = session.getStateByteLength();
      if (bytes > COLLAB_MAX_STATE_BYTES) {
        onSizeLimitWarningChange(sizeLimitWarningFor(isBrief));
      } else if (bytes < COLLAB_MAX_STATE_BYTES - 1024) {
        onSizeLimitWarningChange(null);
      }
    });
  }, [isBrief, onSizeLimitWarningChange, session]);

  const placeholderText = isBrief
    ? "Write a brief... type / for blocks"
    : readOnly
      ? "No description yet."
      : "Add description... type / for blocks or - [ ] for a checklist";

  const editor = useEditor({
    editable: !readOnly,
    immediatelyRender: false,
    ...(isBrief && !readOnly && { autofocus: "start" as const }),
    extensions: [
      ...withAuthenticatedCollabImages(createCollabExtensions(), {
        serviceOrigin,
        getToken,
      }),
      ...createCollabBindingExtensions({
        session,
        user: awarenessUser,
      }),
      Placeholder.configure({
        placeholder: placeholderText,
      }),
    ],
    editorProps: {
      attributes: {
        role: "textbox",
        "aria-multiline": "true",
        "aria-label": isBrief ? "Project brief editor" : "Description",
        "data-slot": isBrief ? "project-brief-editor" : "task-description-editor",
      },
      handleKeyDown: (_view, event) => editorCallbacksRef.current.handleEditorKeyDown(event),
      handleTextInput: (_view, _from, _to, text) =>
        editorCallbacksRef.current.handleEditorTextInput(text),
      handlePaste: (_view, event) => editorCallbacksRef.current.handleEditorPaste(event),
      handleDrop: (_view, event) => editorCallbacksRef.current.handleEditorDrop(event),
    },
    onUpdate({ editor: currentEditor }) {
      editorCallbacksRef.current.syncSlashMenu(currentEditor);
    },
    onSelectionUpdate({ editor: currentEditor }) {
      editorCallbacksRef.current.syncSlashMenu(currentEditor);
    },
  });

  useEffect(() => {
    editorRef.current = editor;
  }, [editor]);

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    editor.setEditable(!readOnly);
    if (readOnly) {
      slashStateRef.current = null;
    }
  }, [editor, readOnly]);

  const activeSlashCommand = readOnly ? null : slashCommand;
  const slashItems = activeSlashCommand ? filterSlashBlockItems(activeSlashCommand.query) : [];

  return (
    <section
      ref={containerRef}
      aria-label={isBrief ? "Brief editor" : "Description"}
      data-slot={isBrief ? "project-brief-editing" : "task-description"}
      className="relative flex flex-col gap-2.5"
    >
      {sizeLimitWarning && (
        <div
          role="alert"
          data-slot={isBrief ? "project-brief-size-warning" : "task-description-size-warning"}
          className="flex items-center gap-2 rounded-inner bg-status-attention-dim px-3 py-2 text-label font-medium text-fg ring-1 ring-status-attention/30 ring-inset"
        >
          <AlertTriangle aria-hidden="true" className="size-3.5 flex-none text-status-attention" />
          <span>{sizeLimitWarning}</span>
        </div>
      )}

      {uploadError && (
        <div
          role="alert"
          data-slot="task-attachment-upload-error"
          className="flex items-center gap-2 rounded-inner bg-status-attention-dim px-3 py-2 text-label font-medium text-fg ring-1 ring-status-attention/30 ring-inset"
        >
          <AlertTriangle aria-hidden="true" className="size-3.5 flex-none text-status-attention" />
          <span className="min-w-0 flex-1">{uploadError}</span>
          <button
            type="button"
            onClick={() => setUploadError(null)}
            className="cursor-pointer rounded-capsule border-0 bg-transparent px-2 py-0.5 text-caption font-medium text-fg-muted hover:bg-fill-regular hover:text-fg"
          >
            Dismiss
          </button>
        </div>
      )}

      <div
        className="sigo-collab-editor"
        data-readonly={readOnly ? "true" : undefined}
        data-testid={isBrief ? undefined : "task-collab-editor-surface"}
      >
        <EditorContent editor={editor} />
      </div>

      {uploads.map((upload) => (
        <TaskAttachmentUploadCard key={upload.id} upload={upload} />
      ))}

      {activeSlashCommand && slashItems.length > 0 && (
        <TaskSlashMenu
          items={slashItems}
          selectedIndex={Math.min(slashSelectedIndex, slashItems.length - 1)}
          position={slashPosition}
          onSelectIndex={(index) => {
            setSlashSelectedIndex(index);
            if (slashStateRef.current) {
              slashStateRef.current = { ...slashStateRef.current, selectedIndex: index };
            }
          }}
          onSelectItem={(item) => {
            if (editor) {
              handleSelectSlashItem(editor, activeSlashCommand, item);
            }
          }}
        />
      )}

      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/gif,image/webp,image/avif"
        aria-hidden="true"
        tabIndex={-1}
        className="hidden"
        onChange={(event) => {
          const files = event.target.files ? Array.from(event.target.files) : [];
          event.target.value = "";
          if (files.length > 0) {
            startImageUploads(files);
          }
        }}
      />
    </section>
  );
}
