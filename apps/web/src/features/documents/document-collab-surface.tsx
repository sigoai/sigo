import {
  createCollabBindingExtensions,
  type CollabAwarenessUser,
  type CollabDocumentSession,
} from "@sigo/collab/client";
import {
  COLLAB_MAX_STATE_BYTES,
  COLLAB_TITLE_FRAGMENT_NAME,
  COLLAB_XML_FRAGMENT_NAME,
  createCollabExtensions,
  createCollabTitleExtensions,
} from "@sigo/collab/schema";
import type { Editor } from "@tiptap/core";
import { Placeholder } from "@tiptap/extensions";
import { EditorContent, useEditor } from "@tiptap/react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { useTiptapEditorFocusRestore } from "../desktop-host/use-tiptap-editor-focus-restore.ts";
import { measureSlashMenuPosition } from "../tasks/task-collab-description-helpers.ts";
import {
  TaskAttachmentUploadCard,
  type PendingAttachmentUpload,
} from "../tasks/task-collab-image.tsx";
import {
  DocumentSurfaceAlerts,
  TableControlsToolbar,
  withCollabBlockViews,
} from "./collab-block-views.tsx";
import { DocumentBlockHandle } from "./document-block-handle.tsx";
import {
  DOCUMENT_BODY_EDITOR_ATTRS,
  DOCUMENT_TITLE_EDITOR_ATTRS,
  checkCollabSizeCap,
  handleDocumentBodyDragOver,
  handleDocumentBodyDrop,
  handleDocumentBodyPaste,
  handleDocumentSlashKeyDown,
  handleDocumentTitleKeyDown,
  renderDocumentPresenceCaret,
  renderDocumentPresenceSelection,
  resolveDocumentSlashState,
  uploadDocumentImages,
  type DocumentSlashState,
} from "./document-collab-helpers.ts";
import { DocumentIconTileControl } from "./document-icons.tsx";
import {
  WorkspaceMentionPickerBridge,
  type EditorMentionHandle,
} from "./document-mention-menu.tsx";
import type { JoinOrderPresencePalette } from "./document-presence.ts";
import {
  applyDocumentSlashItem,
  DocumentSlashMenu,
  filterDocumentSlashItems,
  type ActiveDocumentSlashCommand,
  type DocumentSlashItem,
} from "./document-slash-menu.tsx";

// Live collaborative Document surface (Decision 0077, ADR-0069):
// Two Tiptap editors bound to the same `Y.Doc` (`title` + `default`) sharing one local `UndoManager`.

export interface DocumentCollabSurfaceProps {
  readonly session: CollabDocumentSession;
  readonly palette: JoinOrderPresencePalette;
  readonly workspaceId: string;
  readonly documentId?: string | undefined;
  readonly serviceOrigin: string;
  readonly isOffline: boolean;
  readonly readOnly: boolean;
  readonly paused?: boolean | undefined;
  readonly title: string;
  readonly icon: string | null;
  readonly autoFocusTitle: boolean;
  readonly focusTitleNonce?: number | undefined;
  readonly onOpenIconPicker?: (() => void) | undefined;
  readonly getToken: () => Promise<string>;
  readonly awarenessUser: CollabAwarenessUser | undefined;
  readonly onSizeLimitRejected?: (() => void) | undefined;
  readonly onLocalTitleEdit: (title: string) => void;
  readonly onLocalBodyEdit: () => void;
  readonly bannerSlot?: ReactNode;
  readonly afterBodySlot?: ReactNode;
}

export function DocumentCollabSurface({
  session,
  palette,
  workspaceId,
  documentId,
  serviceOrigin,
  isOffline,
  readOnly,
  paused = false,
  title,
  icon,
  autoFocusTitle,
  focusTitleNonce,
  onOpenIconPicker,
  getToken,
  awarenessUser,
  onSizeLimitRejected,
  onLocalTitleEdit,
  onLocalBodyEdit,
  bannerSlot,
  afterBodySlot,
}: DocumentCollabSurfaceProps) {
  const effectiveReadOnly = readOnly || paused;
  const bodyContainerRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const uploadIdRef = useRef(1);
  const bodyEditorRef = useRef<Editor | null>(null);
  const mentionHandleRef = useRef<EditorMentionHandle | null>(null);
  const slashStateRef = useRef<DocumentSlashState | null>(null);
  const dismissedSlashFromRef = useRef<number | null>(null);

  const [uploads, setUploads] = useState<readonly PendingAttachmentUpload[]>([]);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [slashCommand, setSlashCommand] = useState<ActiveDocumentSlashCommand | null>(null);
  const [slashSelectedIndex, setSlashSelectedIndex] = useState(0);
  const [inTable, setInTable] = useState(false);
  const [slashPosition, setSlashPosition] = useState<{
    readonly top: number;
    readonly left: number;
  }>({ top: 32, left: 0 });

  function startImageUploads(files: readonly File[]) {
    uploadDocumentImages({
      files,
      readOnly: effectiveReadOnly,
      isOffline,
      workspaceId,
      serviceOrigin,
      nextId: () => `doc-upload-${String(uploadIdRef.current++)}`,
      getToken: () => callbacksRef.current.getToken(),
      getEditor: () => bodyEditorRef.current,
      setUploads,
      setError: setUploadError,
    });
  }

  function selectSlashItem(
    editor: Editor,
    command: ActiveDocumentSlashCommand,
    item: DocumentSlashItem,
  ) {
    setSlashCommand(null);
    setSlashSelectedIndex(0);
    slashStateRef.current = null;
    dismissedSlashFromRef.current = null;
    applyDocumentSlashItem(editor, command, item.id, () => fileInputRef.current?.click());
  }

  function syncSlashMenu(editor: Editor) {
    setInTable(!effectiveReadOnly && editor.isActive("table"));
    mentionHandleRef.current?.sync(editor);
    const { next, resetDismissed } = resolveDocumentSlashState(
      editor,
      effectiveReadOnly,
      slashStateRef.current,
      dismissedSlashFromRef.current,
    );
    if (resetDismissed) dismissedSlashFromRef.current = null;
    slashStateRef.current = next;
    setSlashCommand(next?.command ?? null);
    if (next) {
      setSlashSelectedIndex(next.selectedIndex);
      setSlashPosition(measureSlashMenuPosition(editor, bodyContainerRef.current, next.command.to));
    }
  }

  function handleBodyKeyDown(event: KeyboardEvent): boolean {
    if (mentionHandleRef.current?.handleKeyDown(event, bodyEditorRef.current)) {
      return true;
    }
    if (
      !effectiveReadOnly &&
      event.key === "Enter" &&
      !slashStateRef.current &&
      session.getStateByteLength() >= COLLAB_MAX_STATE_BYTES
    ) {
      event.preventDefault();
      onSizeLimitRejected?.();
      return true;
    }
    return handleDocumentSlashKeyDown(event, slashStateRef.current, effectiveReadOnly, {
      onMoveIndex: (next) => {
        if (slashStateRef.current) {
          slashStateRef.current = { ...slashStateRef.current, selectedIndex: next };
        }
        setSlashSelectedIndex(next);
      },
      onSelect: (command, item) => {
        if (bodyEditorRef.current) selectSlashItem(bodyEditorRef.current, command, item);
      },
      onDismiss: () => {
        dismissedSlashFromRef.current = slashStateRef.current?.command.from ?? null;
        setSlashCommand(null);
        slashStateRef.current = null;
      },
    });
  }

  const checkSizeCap = (text: string) =>
    checkCollabSizeCap(session, effectiveReadOnly, text, onSizeLimitRejected);
  const handleBodyPaste = (event: ClipboardEvent) =>
    handleDocumentBodyPaste(event, {
      readOnly: effectiveReadOnly,
      checkSizeCap,
      onUploadImages: startImageUploads,
    });
  const handleBodyDrop = (event: DragEvent) =>
    handleDocumentBodyDrop(event, {
      readOnly: effectiveReadOnly,
      onUploadImages: startImageUploads,
    });

  const callbacks = {
    getToken,
    onLocalTitleEdit,
    onLocalBodyEdit,
    syncSlashMenu,
    handleBodyKeyDown,
    checkSizeCap,
    handleBodyPaste,
    handleBodyDrop,
  };
  const callbacksRef = useRef(callbacks);
  useEffect(() => {
    callbacksRef.current = callbacks;
  });

  const renderCaret = (user: Record<string, unknown>) => renderDocumentPresenceCaret(user, palette);
  const renderSelection = (user: Record<string, unknown>) =>
    renderDocumentPresenceSelection(user, palette);

  const titleEditor = useEditor({
    editable: !effectiveReadOnly,
    immediatelyRender: false,
    ...(autoFocusTitle && !effectiveReadOnly && { autofocus: "end" as const }),
    extensions: [
      ...createCollabTitleExtensions(),
      ...createCollabBindingExtensions({
        session,
        field: COLLAB_TITLE_FRAGMENT_NAME,
        useSharedUndoManager: true,
        user: awarenessUser,
        renderCaret,
        renderSelection,
      }),
      Placeholder.configure({ placeholder: "Untitled" }),
    ],
    editorProps: {
      attributes: DOCUMENT_TITLE_EDITOR_ATTRS,
      handleKeyDown: (_view, event) =>
        handleDocumentTitleKeyDown(
          event,
          () => bodyEditorRef.current,
          () => session.undoManager.stopCapturing(),
        ),
      handleTextInput: (_view, _from, _to, text) => callbacksRef.current.checkSizeCap(text),
    },
    onBlur() {
      session.undoManager.stopCapturing();
    },
    onUpdate({ editor }) {
      callbacksRef.current.onLocalTitleEdit(editor.getText().replace(/\r?\n+/g, " "));
    },
  });

  const bodyEditor = useEditor({
    editable: !effectiveReadOnly,
    immediatelyRender: false,
    extensions: [
      ...withCollabBlockViews(createCollabExtensions(), { serviceOrigin, getToken }),
      ...createCollabBindingExtensions({
        session,
        field: COLLAB_XML_FRAGMENT_NAME,
        useSharedUndoManager: true,
        user: awarenessUser,
        renderCaret,
        renderSelection,
      }),
      Placeholder.configure({
        placeholder: effectiveReadOnly ? "" : "Start writing, or type / for blocks...",
      }),
    ],
    editorProps: {
      attributes: DOCUMENT_BODY_EDITOR_ATTRS,
      handleKeyDown: (_view, event) => callbacksRef.current.handleBodyKeyDown(event),
      handleTextInput: (_view, _from, _to, text) => callbacksRef.current.checkSizeCap(text),
      handlePaste: (_view, event) => callbacksRef.current.handleBodyPaste(event),
      handleDrop: (_view, event) => callbacksRef.current.handleBodyDrop(event),
      handleDOMEvents: {
        dragover: (_view, event) => handleDocumentBodyDragOver(event),
      },
    },
    onUpdate: ({ editor }) => {
      callbacksRef.current.onLocalBodyEdit();
      callbacksRef.current.syncSlashMenu(editor);
    },
    onSelectionUpdate: ({ editor }) => callbacksRef.current.syncSlashMenu(editor),
  });

  useEffect(() => {
    bodyEditorRef.current = bodyEditor;
  }, [bodyEditor]);

  const editorKey = `${workspaceId}:${documentId ?? "draft"}`;
  useTiptapEditorFocusRestore(titleEditor, `${editorKey}:title`);
  useTiptapEditorFocusRestore(bodyEditor, `${editorKey}:body`);

  useEffect(() => {
    if (titleEditor && !titleEditor.isDestroyed) titleEditor.setEditable(!effectiveReadOnly);
    if (bodyEditor && !bodyEditor.isDestroyed) {
      bodyEditor.setEditable(!effectiveReadOnly);
      if (effectiveReadOnly) slashStateRef.current = null;
    }
  }, [bodyEditor, effectiveReadOnly, titleEditor]);

  useEffect(() => {
    if (!focusTitleNonce || effectiveReadOnly || !titleEditor || titleEditor.isDestroyed) return;
    titleEditor.commands.focus("all");
  }, [effectiveReadOnly, focusTitleNonce, titleEditor]);

  const activeSlashCommand = effectiveReadOnly ? null : slashCommand;
  const slashItems = activeSlashCommand ? filterDocumentSlashItems(activeSlashCommand.query) : [];

  return (
    <article
      aria-label={title}
      className="thin-scroll flex min-h-0 flex-1 flex-col overflow-y-auto px-6 pt-5 pb-12"
    >
      <div className="mx-auto flex w-full max-w-185 flex-col pl-11">
        {bannerSlot}

        <DocumentSurfaceAlerts
          sizeLimitWarning={null}
          uploadError={uploadError}
          onDismissUploadError={() => setUploadError(null)}
        />

        <div
          data-slot="document-editor-content"
          data-paused={paused ? "true" : undefined}
          className={paused ? "opacity-60" : undefined}
        >
          <DocumentIconTileControl
            icon={icon}
            readOnly={effectiveReadOnly}
            onOpenIconPicker={onOpenIconPicker}
          />

          <div
            className="sigo-doc-title-editor mb-3.5"
            data-readonly={effectiveReadOnly ? "true" : undefined}
          >
            <EditorContent editor={titleEditor} />
          </div>

          <div ref={bodyContainerRef} className="relative -ml-11 flex flex-col gap-2.5 pl-11">
            <DocumentBlockHandle
              editor={bodyEditor}
              containerRef={bodyContainerRef}
              readOnly={effectiveReadOnly}
            />

            {inTable && <TableControlsToolbar editor={bodyEditor} readOnly={effectiveReadOnly} />}

            <div
              className="sigo-collab-editor sigo-doc-body-editor"
              data-readonly={effectiveReadOnly ? "true" : undefined}
            >
              <EditorContent editor={bodyEditor} />
            </div>

            {uploads.map((upload) => (
              <TaskAttachmentUploadCard key={upload.id} upload={upload} />
            ))}

            {activeSlashCommand && slashItems.length > 0 && (
              <DocumentSlashMenu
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
                  if (bodyEditor) selectSlashItem(bodyEditor, activeSlashCommand, item);
                }}
              />
            )}

            <WorkspaceMentionPickerBridge
              includeExplainers
              editor={bodyEditor}
              containerRef={bodyContainerRef}
              readOnly={effectiveReadOnly}
              currentDocumentId={documentId}
              handleRef={mentionHandleRef}
            />
          </div>
        </div>

        {afterBodySlot}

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
            if (files.length > 0) startImageUploads(files);
          }}
        />
      </div>
    </article>
  );
}
