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
import { use, useEffect, useRef, useState, type ReactNode } from "react";

import { useTiptapEditorFocusRestore } from "../desktop-host/use-tiptap-editor-focus-restore.ts";
import {
  TaskAttachmentUploadCard,
  type PendingAttachmentUpload,
} from "../tasks/task-collab-image.tsx";
import { StrandedTaskComments } from "../tasks/unsent-task-comments.tsx";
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
  handleDocumentTitleKeyDown,
  renderDocumentPresenceCaret,
  renderDocumentPresenceSelection,
  uploadDocumentImages,
} from "./document-collab-helpers.ts";
import {
  documentCommentHighlights,
  useDocumentCommentMarks,
} from "./document-comment-highlights.ts";
import { DocumentCommentRail } from "./document-comment-rail.tsx";
import { DocumentCommentsContext } from "./document-comments.ts";
import { DocumentIconTileControl } from "./document-icons.tsx";
import {
  WorkspaceMentionPickerBridge,
  type EditorMentionHandle,
} from "./document-mention-menu.tsx";
import type { JoinOrderPresencePalette } from "./document-presence.ts";
import { DocumentSlashMenu } from "./document-slash-menu.tsx";
import { useSlashMenu } from "./use-slash-menu.ts";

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

  const [uploads, setUploads] = useState<readonly PendingAttachmentUpload[]>([]);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [inTable, setInTable] = useState(false);
  const slash = useSlashMenu({
    containerRef: bodyContainerRef,
    readOnly: effectiveReadOnly,
    onPickImage: () => fileInputRef.current?.click(),
  });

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

  function syncSlashMenu(editor: Editor) {
    setInTable(!effectiveReadOnly && editor.isActive("table"));
    mentionHandleRef.current?.sync(editor);
    slash.sync(editor);
  }

  function handleBodyKeyDown(event: KeyboardEvent): boolean {
    if (mentionHandleRef.current?.handleKeyDown(event, bodyEditorRef.current)) {
      return true;
    }
    if (
      !effectiveReadOnly &&
      event.key === "Enter" &&
      !slash.isOpen() &&
      session.getStateByteLength() >= COLLAB_MAX_STATE_BYTES
    ) {
      event.preventDefault();
      onSizeLimitRejected?.();
      return true;
    }
    return slash.handleKeyDown(event);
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
      documentCommentHighlights,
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

  const comments = use(DocumentCommentsContext);
  const { begin, offer, ranges } = useDocumentCommentMarks(
    bodyEditor,
    session,
    comments,
    bodyContainerRef,
  );
  const visible = comments?.open && bodyEditor;
  const editorKey = `${workspaceId}:${documentId ?? "draft"}`;
  useTiptapEditorFocusRestore(titleEditor, `${editorKey}:title`);
  useTiptapEditorFocusRestore(bodyEditor, `${editorKey}:body`);

  useEffect(() => {
    if (titleEditor && !titleEditor.isDestroyed) titleEditor.setEditable(!effectiveReadOnly);
    if (bodyEditor && !bodyEditor.isDestroyed) bodyEditor.setEditable(!effectiveReadOnly);
  }, [bodyEditor, effectiveReadOnly, titleEditor]);

  useEffect(() => {
    if (!focusTitleNonce || effectiveReadOnly || !titleEditor || titleEditor.isDestroyed) return;
    titleEditor.commands.focus("all");
  }, [effectiveReadOnly, focusTitleNonce, titleEditor]);

  return (
    <article
      aria-label={title}
      className="thin-scroll flex min-h-0 flex-1 flex-col overflow-y-auto px-6 pt-5 pb-12"
    >
      <div
        className={
          visible
            ? comments.narrow
              ? "mx-auto flex w-full max-w-194 items-start gap-2"
              : "mx-auto flex w-full max-w-261 items-start gap-12"
            : "contents"
        }
      >
        <div className="mx-auto flex w-full max-w-185 min-w-0 flex-col pl-11">
          {bannerSlot}
          {comments?.known && (
            <StrandedTaskComments
              threads={comments.threads}
              drafts={comments.commentDrafts}
              taskId={comments.documentId}
            />
          )}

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
              {offer && (
                <button
                  type="button"
                  style={{ left: offer.left, top: offer.top }}
                  className="absolute z-20 flex h-8.5 cursor-pointer items-center rounded-capsule border border-line-overlay bg-surface-popover px-3 text-body font-medium text-fg-on-popover shadow-composer"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => begin?.(offer.from, offer.to)}
                >
                  Comment
                </button>
              )}
              <DocumentBlockHandle
                onComment={begin}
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

              {slash.menuProps && <DocumentSlashMenu {...slash.menuProps} />}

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
        {visible && <DocumentCommentRail editor={visible} comments={comments} ranges={ranges} />}
      </div>
    </article>
  );
}
