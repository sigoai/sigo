import { createCollabBindingExtensions } from "@sigo/collab/client";
import { COLLAB_MAX_STATE_BYTES, createCollabExtensions } from "@sigo/collab/schema";
import type { Editor } from "@tiptap/core";
import { Placeholder } from "@tiptap/extensions";
import { EditorContent, useEditor } from "@tiptap/react";
import { AlertTriangle } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { cn } from "../../ui/index.ts";
import { useTiptapEditorFocusRestore } from "../desktop-host/use-tiptap-editor-focus-restore.ts";
import { TableControlsToolbar, withCollabBlockViews } from "../documents/collab-block-views.tsx";
import {
  WorkspaceMentionPickerBridge,
  type EditorMentionHandle,
} from "../documents/document-mention-menu.tsx";
import { useSlashMenu } from "../documents/use-slash-menu.ts";
import { uploadWorkspaceAttachment, validateAttachmentFile } from "./task-attachments.ts";
import { TaskChecklistInEditor } from "./task-checklist-in-editor.tsx";
import { createChecklistVerdicts } from "./task-checklist-verdicts.ts";
import {
  extractImageFiles,
  type CollabTiptapSurfaceProps,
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
import { findActiveSlashCommand, TaskSlashMenu } from "./task-slash-menu.tsx";

export function CollabTiptapSurface({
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
  answer,
  onChecklistStand,
}: CollabTiptapSurfaceProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const uploadIdRef = useRef(1);
  const editorRef = useRef<Editor | null>(null);
  const mentionHandleRef = useRef<EditorMentionHandle | null>(null);

  const selectionToolbar = useTaskDescriptionSelectionToolbar(containerRef, {
    readOnly,
    onConvertSelection,
    session,
  });
  const [uploads, setUploads] = useState<readonly PendingAttachmentUpload[]>(
    () => initialUploads ?? [],
  );
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [inTable, setInTable] = useState(false);
  const slash = useSlashMenu({
    containerRef,
    readOnly,
    find: findActiveSlashCommand,
    onPickImage: () => fileInputRef.current?.click(),
    initialOpen: initialSlashOpen,
  });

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

  function syncSlashMenu(editor: Editor) {
    selectionToolbar.sync(editor);
    setInTable(!readOnly && editor.isActive("table"));
    mentionHandleRef.current?.sync(editor);
    slash.sync(editor);
  }

  function handleEditorKeyDown(event: KeyboardEvent): boolean {
    if (selectionToolbar.handleKeyDown(event, editorRef.current)) return true;
    if (mentionHandleRef.current?.handleKeyDown(event, editorRef.current)) {
      return true;
    }
    return slash.handleKeyDown(event);
  }

  function handleEditorTextInput(text: string): boolean {
    if (readOnly) return true;
    const addedBytes = textEncoder.encode(text).byteLength;
    if (session.getStateByteLength() + addedBytes > COLLAB_MAX_STATE_BYTES) {
      onSizeLimitWarningChange(sizeLimitWarningFor());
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
        onSizeLimitWarningChange(sizeLimitWarningFor());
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
        onSizeLimitWarningChange(sizeLimitWarningFor());
      } else if (bytes < COLLAB_MAX_STATE_BYTES - 1024) {
        onSizeLimitWarningChange(null);
      }
    });
  }, [onSizeLimitWarningChange, session]);

  const [verdicts] = useState(createChecklistVerdicts);
  const placeholderText = taskDescriptionPlaceholder(isBrief, readOnly);

  const editor = useEditor({
    editable: !readOnly,
    immediatelyRender: false,
    extensions: [
      ...verdicts.withPlaces(
        withCollabBlockViews(createCollabExtensions(), {
          serviceOrigin,
          getToken,
        }),
      ),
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
        "aria-label": "Description",
        "data-slot": "task-description-editor",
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
  }, [editor, readOnly]);

  return (
    <section
      ref={containerRef}
      aria-label="Description"
      data-slot="task-description"
      className="relative flex flex-col gap-2.5"
    >
      {sizeLimitWarning && (
        <div
          role="alert"
          data-slot="task-description-size-warning"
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
            className="cursor-pointer rounded-capsule border-0 bg-transparent px-2 py-0.5 text-label font-medium text-fg-muted hover:bg-fill-regular hover:text-fg"
          >
            Dismiss
          </button>
        </div>
      )}

      <TaskDescriptionSelectionToolbar editor={editor} toolbar={selectionToolbar} />
      {inTable && <TableControlsToolbar editor={editor} readOnly={readOnly} />}

      <div
        className={cn("sigo-collab-editor", isBrief && "sigo-brief-text")}
        data-readonly={readOnly ? "true" : undefined}
        data-settled={answer?.isSettled ? "true" : undefined}
        data-testid={isBrief ? undefined : "task-collab-editor-surface"}
      >
        <EditorContent editor={editor} />
      </div>
      <TaskChecklistInEditor
        editor={editor}
        verdicts={verdicts}
        answer={answer}
        onStand={onChecklistStand}
      />

      {uploads.map((upload) => (
        <TaskAttachmentUploadCard key={upload.id} upload={upload} />
      ))}

      {slash.menuProps && <TaskSlashMenu {...slash.menuProps} />}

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
