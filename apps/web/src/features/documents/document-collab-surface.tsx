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
import { AlertTriangle } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import {
  extractImageFiles,
  measureSlashMenuPosition,
  textEncoder,
} from "../tasks/task-collab-description-helpers.ts";
import {
  TaskAttachmentUploadCard,
  withAuthenticatedCollabImages,
  type PendingAttachmentUpload,
} from "../tasks/task-collab-image.tsx";
import {
  applySlashBlockItem,
  filterSlashBlockItems,
  findActiveSlashCommand,
  TaskSlashMenu,
  type ActiveSlashCommand,
  type SlashBlockItem,
} from "../tasks/task-slash-menu.tsx";
import {
  DOCUMENT_SIZE_LIMIT_MESSAGE,
  handleDocumentSlashKeyDown,
  renderDocumentPresenceCaret,
  renderDocumentPresenceSelection,
  uploadDocumentImages,
  type DocumentSlashState,
} from "./document-collab-helpers.ts";
import { DocumentIconTileControl } from "./document-icons.tsx";
import type { JoinOrderPresencePalette } from "./document-presence.ts";

// Live collaborative Document surface (Decision 0077, ADR-0069):
// Two Tiptap editors bound to the same `Y.Doc` (`title` + `default`) sharing one local `UndoManager`.

export interface DocumentCollabSurfaceProps {
  readonly session: CollabDocumentSession;
  readonly palette: JoinOrderPresencePalette;
  readonly workspaceId: string;
  readonly serviceOrigin: string;
  readonly isOffline: boolean;
  readonly readOnly: boolean;
  readonly title: string;
  readonly icon: string | null;
  readonly autoFocusTitle: boolean;
  readonly focusTitleNonce?: number | undefined;
  readonly onOpenIconPicker?: (() => void) | undefined;
  readonly getToken: () => Promise<string>;
  readonly awarenessUser: CollabAwarenessUser | undefined;
  readonly sizeLimitWarning: string | null;
  readonly onSizeLimitWarningChange: (warning: string | null) => void;
  readonly onLocalTitleEdit: (title: string) => void;
  readonly onLocalBodyEdit: () => void;
  readonly bannerSlot?: ReactNode;
  readonly afterBodySlot?: ReactNode;
}

export function DocumentCollabSurface({
  session,
  palette,
  workspaceId,
  serviceOrigin,
  isOffline,
  readOnly,
  title,
  icon,
  autoFocusTitle,
  focusTitleNonce,
  onOpenIconPicker,
  getToken,
  awarenessUser,
  sizeLimitWarning,
  onSizeLimitWarningChange,
  onLocalTitleEdit,
  onLocalBodyEdit,
  bannerSlot,
  afterBodySlot,
}: DocumentCollabSurfaceProps) {
  const bodyContainerRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const uploadIdRef = useRef(1);
  const bodyEditorRef = useRef<Editor | null>(null);
  const slashStateRef = useRef<DocumentSlashState | null>(null);

  const [uploads, setUploads] = useState<readonly PendingAttachmentUpload[]>([]);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [slashCommand, setSlashCommand] = useState<ActiveSlashCommand | null>(null);
  const [slashSelectedIndex, setSlashSelectedIndex] = useState(0);
  const [slashPosition, setSlashPosition] = useState<{
    readonly top: number;
    readonly left: number;
  }>({ top: 32, left: 0 });

  function startImageUploads(files: readonly File[]) {
    uploadDocumentImages({
      files,
      readOnly,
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

  function selectSlashItem(editor: Editor, command: ActiveSlashCommand, item: SlashBlockItem) {
    setSlashCommand(null);
    setSlashSelectedIndex(0);
    slashStateRef.current = null;
    applySlashBlockItem(editor, command, item.id, () => fileInputRef.current?.click());
  }

  function syncSlashMenu(editor: Editor) {
    const found = readOnly ? null : findActiveSlashCommand(editor);
    const items = found ? filterSlashBlockItems(found.query) : [];
    if (!found || items.length === 0) {
      setSlashCommand(null);
      slashStateRef.current = null;
      return;
    }
    const nextIndex =
      slashStateRef.current?.command.from === found.from
        ? Math.min(slashStateRef.current.selectedIndex, items.length - 1)
        : 0;
    slashStateRef.current = { command: found, items, selectedIndex: nextIndex };
    setSlashCommand(found);
    setSlashSelectedIndex(nextIndex);
    setSlashPosition(measureSlashMenuPosition(editor, bodyContainerRef.current, found.to));
  }

  function handleBodyKeyDown(event: KeyboardEvent): boolean {
    return handleDocumentSlashKeyDown(event, slashStateRef.current, readOnly, {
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
        setSlashCommand(null);
        slashStateRef.current = null;
      },
    });
  }

  function checkSizeCap(text: string): boolean {
    if (readOnly) return true;
    if (
      session.getStateByteLength() + textEncoder.encode(text).byteLength >
      COLLAB_MAX_STATE_BYTES
    ) {
      onSizeLimitWarningChange(DOCUMENT_SIZE_LIMIT_MESSAGE);
      return true;
    }
    return false;
  }

  function handleBodyPaste(event: ClipboardEvent): boolean {
    if (readOnly) return true;
    const files = extractImageFiles(event.clipboardData);
    if (files.length > 0) {
      event.preventDefault();
      startImageUploads(files);
      return true;
    }
    const pastedText = event.clipboardData?.getData("text/plain") ?? "";
    if (pastedText.length > 0 && checkSizeCap(pastedText)) {
      event.preventDefault();
      return true;
    }
    return false;
  }

  function handleBodyDrop(event: DragEvent): boolean {
    if (readOnly) return true;
    const files = extractImageFiles(event.dataTransfer);
    if (files.length === 0) return false;
    event.preventDefault();
    startImageUploads(files);
    return true;
  }

  const callbacksRef = useRef({
    getToken,
    onLocalTitleEdit,
    onLocalBodyEdit,
    syncSlashMenu,
    handleBodyKeyDown,
    checkSizeCap,
    handleBodyPaste,
    handleBodyDrop,
  });

  useEffect(() => {
    callbacksRef.current = {
      getToken,
      onLocalTitleEdit,
      onLocalBodyEdit,
      syncSlashMenu,
      handleBodyKeyDown,
      checkSizeCap,
      handleBodyPaste,
      handleBodyDrop,
    };
  });

  useEffect(
    () =>
      session.subscribe(() => {
        const bytes = session.getStateByteLength();
        if (bytes > COLLAB_MAX_STATE_BYTES) onSizeLimitWarningChange(DOCUMENT_SIZE_LIMIT_MESSAGE);
        else if (bytes < COLLAB_MAX_STATE_BYTES - 1024) onSizeLimitWarningChange(null);
      }),
    [onSizeLimitWarningChange, session],
  );

  const renderCaret = (user: Record<string, unknown>) => renderDocumentPresenceCaret(user, palette);
  const renderSelection = (user: Record<string, unknown>) =>
    renderDocumentPresenceSelection(user, palette);

  const titleEditor = useEditor({
    editable: !readOnly,
    immediatelyRender: false,
    ...(autoFocusTitle && !readOnly && { autofocus: "end" as const }),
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
      attributes: {
        role: "textbox",
        "aria-label": "Document title",
        "aria-multiline": "false",
        "data-slot": "document-title-editor",
      },
      handleKeyDown: (_view, event) => {
        if (event.key !== "Enter") return false;
        event.preventDefault();
        event.stopPropagation();
        requestAnimationFrame(() => {
          bodyEditorRef.current?.commands.focus("start");
        });
        return true;
      },
      handleTextInput: (_view, _from, _to, text) => callbacksRef.current.checkSizeCap(text),
    },
    onUpdate({ editor }) {
      callbacksRef.current.onLocalTitleEdit(editor.getText().replace(/\r?\n+/g, " "));
    },
  });

  const bodyEditor = useEditor({
    editable: !readOnly,
    immediatelyRender: false,
    extensions: [
      ...withAuthenticatedCollabImages(createCollabExtensions(), { serviceOrigin, getToken }),
      ...createCollabBindingExtensions({
        session,
        field: COLLAB_XML_FRAGMENT_NAME,
        useSharedUndoManager: true,
        user: awarenessUser,
        renderCaret,
        renderSelection,
      }),
      Placeholder.configure({
        placeholder: readOnly ? "" : "Start writing, or type / for blocks...",
      }),
    ],
    editorProps: {
      attributes: {
        role: "textbox",
        "aria-multiline": "true",
        "aria-label": "Document body",
        "data-slot": "document-body-editor",
      },
      handleKeyDown: (_view, event) => callbacksRef.current.handleBodyKeyDown(event),
      handleTextInput: (_view, _from, _to, text) => callbacksRef.current.checkSizeCap(text),
      handlePaste: (_view, event) => callbacksRef.current.handleBodyPaste(event),
      handleDrop: (_view, event) => callbacksRef.current.handleBodyDrop(event),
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

  useEffect(() => {
    if (titleEditor && !titleEditor.isDestroyed) titleEditor.setEditable(!readOnly);
    if (bodyEditor && !bodyEditor.isDestroyed) {
      bodyEditor.setEditable(!readOnly);
      if (readOnly) slashStateRef.current = null;
    }
  }, [bodyEditor, readOnly, titleEditor]);

  useEffect(() => {
    if (!focusTitleNonce || readOnly || !titleEditor || titleEditor.isDestroyed) return;
    titleEditor.commands.focus("all");
  }, [focusTitleNonce, readOnly, titleEditor]);

  const activeSlashCommand = readOnly ? null : slashCommand;
  const slashItems = activeSlashCommand ? filterSlashBlockItems(activeSlashCommand.query) : [];

  return (
    <article
      aria-label={title}
      className="thin-scroll flex min-h-0 flex-1 flex-col overflow-y-auto px-6 pt-5 pb-12"
    >
      <div className="mx-auto flex w-full max-w-185 flex-col pl-11">
        {bannerSlot}

        {sizeLimitWarning && (
          <div
            role="alert"
            data-slot="document-size-warning"
            className="mb-4 flex items-center gap-2 rounded-card bg-status-attention-dim px-3 py-2 text-label font-medium text-fg ring-1 ring-line-hair ring-inset"
          >
            <AlertTriangle aria-hidden="true" className="size-4 flex-none text-danger" />
            <span>{sizeLimitWarning}</span>
          </div>
        )}

        {uploadError && (
          <div
            role="alert"
            className="mb-4 flex items-center gap-2 rounded-card bg-status-attention-dim px-3 py-2 text-label font-medium text-fg ring-1 ring-line-hair ring-inset"
          >
            <AlertTriangle aria-hidden="true" className="size-4 flex-none text-danger" />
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

        <DocumentIconTileControl
          icon={icon}
          readOnly={readOnly}
          onOpenIconPicker={onOpenIconPicker}
        />

        <div className="sigo-doc-title-editor mb-3.5" data-readonly={readOnly ? "true" : undefined}>
          <EditorContent editor={titleEditor} />
        </div>

        <div ref={bodyContainerRef} className="relative flex flex-col gap-2.5">
          <div
            className="sigo-collab-editor sigo-doc-body-editor"
            data-readonly={readOnly ? "true" : undefined}
          >
            <EditorContent editor={bodyEditor} />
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
                if (bodyEditor) selectSlashItem(bodyEditor, activeSlashCommand, item);
              }}
            />
          )}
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
