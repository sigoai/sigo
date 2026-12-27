import {
  createCollabExtensions,
  markdownToProseMirrorJson,
  proseMirrorJsonToMarkdown,
} from "@sigo/collab/schema";
import type { Editor } from "@tiptap/core";
import { Placeholder } from "@tiptap/extensions";
import { EditorContent, useEditor } from "@tiptap/react";
import { useEffect, useRef, useState } from "react";

import { withCollabBlockViews } from "../documents/collab-block-views.tsx";
import {
  WorkspaceMentionPickerBridge,
  type EditorMentionHandle,
} from "../documents/document-mention-menu.tsx";
import { useSlashMenu } from "../documents/use-slash-menu.ts";
import { uploadWorkspaceAttachment, validateAttachmentFile } from "./task-attachments.ts";
import { TaskAttachmentUploadCard, type PendingAttachmentUpload } from "./task-collab-image.tsx";
import { findActiveSlashCommand, TaskSlashMenu } from "./task-slash-menu.tsx";

// Shared Tiptap 3 rich-text description input used by NewTaskDialog (Decision 0075, 0124, SIGO-655).
// Uses the exact same `createCollabExtensions()` schema, `/` slash menu, and interactive checklists
// as TaskDetailView without creating a remote room until the Task is created.

export interface TaskRichDescriptionInputProps {
  readonly value: string;
  readonly onChange: (markdown: string) => void;
  readonly placeholder?: string | undefined;
  readonly label?: "Description" | "Brief" | undefined;
  readonly autoFocus?: boolean | undefined;
  readonly workspaceId?: string | undefined;
  readonly serviceOrigin?: string | undefined;
  readonly getToken?: (() => Promise<string>) | undefined;
  /** Increment to imperatively reset editor contents (e.g. Discard or Create more). */
  readonly resetCounter?: number | undefined;
}

export function TaskRichDescriptionInput({
  value,
  onChange,
  placeholder = "Add description... use - [ ] for what done looks like",
  label = "Description",
  autoFocus = false,
  workspaceId,
  serviceOrigin = "",
  getToken,
  resetCounter = 0,
}: TaskRichDescriptionInputProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const editorRef = useRef<Editor | null>(null);
  const mentionHandleRef = useRef<EditorMentionHandle | null>(null);
  const lastEmittedRef = useRef(value);
  const uploadIdRef = useRef(1);

  const [uploads, setUploads] = useState<readonly PendingAttachmentUpload[]>([]);

  const canUpload = Boolean(workspaceId && serviceOrigin && getToken);
  const slash = useSlashMenu({
    containerRef,
    find: findActiveSlashCommand,
    ...(canUpload && { onPickImage: () => fileInputRef.current?.click() }),
  });

  function resolveToken(): Promise<string> {
    return getToken ? getToken() : Promise.reject(new Error("Upload unavailable"));
  }

  function startImageUploads(files: readonly File[]) {
    if (!canUpload || !workspaceId || files.length === 0) return;
    for (const file of files) {
      if (validateAttachmentFile(file)) continue;
      const uploadId = `draft-upload-${String(uploadIdRef.current)}`;
      uploadIdRef.current += 1;
      const filename = file.name || "pasted-image.png";
      setUploads((prev) => [...prev, { id: uploadId, filename, percent: 15 }]);
      void uploadWorkspaceAttachment({
        serviceOrigin,
        workspaceId,
        file,
        getToken: () => editorCallbacksRef.current.resolveToken(),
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
        .catch(() => {
          setUploads((prev) => prev.filter((item) => item.id !== uploadId));
        });
    }
  }

  function syncSlashMenu(editor: Editor) {
    mentionHandleRef.current?.sync(editor);
    slash.sync(editor);
  }

  const editorCallbacksRef = useRef({
    onChange,
    resolveToken,
    startImageUploads,
    handleSlashKeyDown: slash.handleKeyDown,
    syncSlashMenu,
  });

  useEffect(() => {
    editorCallbacksRef.current = {
      onChange,
      resolveToken,
      startImageUploads,
      handleSlashKeyDown: slash.handleKeyDown,
      syncSlashMenu,
    };
  });

  const editor = useEditor({
    immediatelyRender: false,
    ...(autoFocus && { autofocus: "start" as const }),
    ...(value.trim().length > 0 && { content: markdownToProseMirrorJson(value) }),
    extensions: [
      ...withCollabBlockViews(createCollabExtensions(), {
        serviceOrigin,
        getToken,
      }),
      Placeholder.configure({
        placeholder,
      }),
    ],
    editorProps: {
      attributes: {
        role: "textbox",
        "aria-multiline": "true",
        "aria-label": label,
        "data-slot": label === "Brief" ? "new-project-brief-editor" : "new-task-description-editor",
      },
      handleKeyDown(_view, event) {
        if (mentionHandleRef.current?.handleKeyDown(event, editorRef.current)) {
          return true;
        }
        return editorCallbacksRef.current.handleSlashKeyDown(event);
      },
      handlePaste(_view, event) {
        if (!canUpload) return false;
        const files = event.clipboardData?.files
          ? Array.from(event.clipboardData.files).filter((file) => file.type.startsWith("image/"))
          : [];
        if (files.length > 0) {
          event.preventDefault();
          editorCallbacksRef.current.startImageUploads(files);
          return true;
        }
        return false;
      },
    },
    onUpdate({ editor: currentEditor }) {
      const markdown = proseMirrorJsonToMarkdown(currentEditor.getJSON());
      lastEmittedRef.current = markdown;
      editorCallbacksRef.current.onChange(markdown);
      editorCallbacksRef.current.syncSlashMenu(currentEditor);
    },
    onSelectionUpdate({ editor: currentEditor }) {
      editorCallbacksRef.current.syncSlashMenu(currentEditor);
    },
  });

  useEffect(() => {
    editorRef.current = editor;
  }, [editor]);

  // Synchronize external resets (e.g. Discard or Create more clearing the form).
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    if (value === lastEmittedRef.current && resetCounter === 0) return;
    lastEmittedRef.current = value;
    const nextContent = value.trim().length > 0 ? markdownToProseMirrorJson(value) : "";
    editor.commands.setContent(nextContent, { emitUpdate: false });
  }, [editor, resetCounter, value]);

  return (
    <div ref={containerRef} className="relative flex flex-col gap-2">
      <div className="sigo-collab-editor" data-compact="true">
        <EditorContent editor={editor} />
      </div>

      {uploads.map((upload) => (
        <TaskAttachmentUploadCard key={upload.id} upload={upload} />
      ))}

      {slash.menuProps && <TaskSlashMenu {...slash.menuProps} position={{ top: 28, left: 0 }} />}

      <WorkspaceMentionPickerBridge
        includeExplainers={label === "Description"}
        editor={editor}
        containerRef={containerRef}
        readOnly={false}
        handleRef={mentionHandleRef}
      />

      {canUpload && (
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
      )}
    </div>
  );
}
