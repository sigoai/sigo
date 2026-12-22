import { createCollabBindingExtensions } from "@sigo/collab/client";
import { COLLAB_MAX_STATE_BYTES, createCollabExtensions } from "@sigo/collab/schema";
import type { Editor } from "@tiptap/core";
import { Placeholder } from "@tiptap/extensions";
import { EditorContent, useEditor } from "@tiptap/react";
import { AlertTriangle } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useTiptapEditorFocusRestore } from "../desktop-host/use-tiptap-editor-focus-restore.ts";
import { TableControlsToolbar, withCollabBlockViews } from "../documents/collab-block-views.tsx";
import {
  WorkspaceMentionPickerBridge,
  type EditorMentionHandle,
} from "../documents/document-mention-menu.tsx";
import { uploadWorkspaceAttachment, validateAttachmentFile } from "./task-attachments.ts";
import {
  extractImageFiles,
  type CollabTiptapSurfaceProps,
  measureSlashMenuPosition,
  sizeLimitWarningFor,
  taskDescriptionPlaceholder,
  textEncoder,
} from "./task-collab-description-helpers.ts";
import {
  TaskAttachmentInput,
  TaskAttachmentUploadCard,
  type PendingAttachmentUpload,
} from "./task-collab-image.tsx";
import {
  TaskDescriptionSelectionToolbar,
  useTaskDescriptionSelectionToolbar,
} from "./task-description-selection-toolbar.tsx";
import {
  applySlashBlockItem,
  filterSlashBlockItems,
  findActiveSlashCommand,
  TaskSlashMenu,
  type ActiveSlashCommand,
  type SlashBlockItem,
} from "./task-slash-menu.tsx";

export function CollabTiptapSurface({
  isBrief,
  onConvertSelection,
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
  focusRestoreKey,
}: CollabTiptapSurfaceProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const uploadIdRef = useRef(1);
  const editorRef = useRef<Editor | null>(null);
  const mentionHandleRef = useRef<EditorMentionHandle | null>(null);
  const slashStateRef = useRef<{
    readonly command: ActiveSlashCommand;
    readonly items: readonly SlashBlockItem[];
    readonly selectedIndex: number;
  } | null>(null);

  const selectionToolbar = useTaskDescriptionSelectionToolbar(containerRef, {
    isBrief,
    readOnly,
    onConvertSelection,
    session,
  });
  const [uploads, setUploads] = useState<readonly PendingAttachmentUpload[]>(
    () => initialUploads ?? [],
  );
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [slashCommand, setSlashCommand] = useState<ActiveSlashCommand | null>(
    initialSlashOpen ? { from: 0, to: 0, query: "" } : null,
  );
  const [slashSelectedIndex, setSlashSelectedIndex] = useState(0);
  const [inTable, setInTable] = useState(false);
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
    selectionToolbar.sync(editor);
    setInTable(!readOnly && editor.isActive("table"));
    mentionHandleRef.current?.sync(editor);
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
    if (selectionToolbar.handleKeyDown(event, editorRef.current)) return true;
    if (mentionHandleRef.current?.handleKeyDown(event, editorRef.current)) {
      return true;
    }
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

  const placeholderText = taskDescriptionPlaceholder(isBrief, readOnly);

  const editor = useEditor({
    editable: !readOnly,
    immediatelyRender: false,
    ...(isBrief && !readOnly && { autofocus: "start" as const }),
    extensions: [
      ...withCollabBlockViews(createCollabExtensions(), {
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

  useTiptapEditorFocusRestore(editor, focusRestoreKey);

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

      <TaskDescriptionSelectionToolbar editor={editor} toolbar={selectionToolbar} />
      {inTable && <TableControlsToolbar editor={editor} readOnly={readOnly} />}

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

      <WorkspaceMentionPickerBridge
        includeExplainers
        editor={editor}
        containerRef={containerRef}
        readOnly={readOnly}
        handleRef={mentionHandleRef}
      />

      <TaskAttachmentInput inputRef={fileInputRef} onSelect={startImageUploads} />
    </section>
  );
}
