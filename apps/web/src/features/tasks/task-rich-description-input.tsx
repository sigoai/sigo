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
import { uploadWorkspaceAttachment, validateAttachmentFile } from "./task-attachments.ts";
import { TaskAttachmentUploadCard, type PendingAttachmentUpload } from "./task-collab-image.tsx";
import {
  applySlashBlockItem,
  filterSlashBlockItems,
  findActiveSlashCommand,
  TaskSlashMenu,
  type ActiveSlashCommand,
  type SlashBlockItem,
} from "./task-slash-menu.tsx";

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
  const slashStateRef = useRef<{
    readonly command: ActiveSlashCommand;
    readonly items: readonly SlashBlockItem[];
    readonly selectedIndex: number;
  } | null>(null);

  const [uploads, setUploads] = useState<readonly PendingAttachmentUpload[]>([]);
  const [slashCommand, setSlashCommand] = useState<ActiveSlashCommand | null>(null);
  const [slashSelectedIndex, setSlashSelectedIndex] = useState(0);

  const canUpload = Boolean(workspaceId && serviceOrigin && getToken);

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
    mentionHandleRef.current?.sync(editor);
    const found = findActiveSlashCommand(editor);
    if (!found) {
      setSlashCommand(null);
      slashStateRef.current = null;
      return;
    }
    const items = filterSlashBlockItems(found.query, { includeImage: canUpload });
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
  }

  const editorCallbacksRef = useRef({
    onChange,
    resolveToken,
    startImageUploads,
    handleSelectSlashItem,
    syncSlashMenu,
  });

  useEffect(() => {
    editorCallbacksRef.current = {
      onChange,
      resolveToken,
      startImageUploads,
      handleSelectSlashItem,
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
        const activeSlash = slashStateRef.current;
        if (!activeSlash) return false;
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
            editorCallbacksRef.current.handleSelectSlashItem(editorRef.current, command, chosen);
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

  const slashItems = slashCommand
    ? filterSlashBlockItems(slashCommand.query, { includeImage: canUpload })
    : [];

  return (
    <div ref={containerRef} className="relative flex flex-col gap-2">
      <div className="sigo-collab-editor" data-compact="true">
        <EditorContent editor={editor} />
      </div>

      {uploads.map((upload) => (
        <TaskAttachmentUploadCard key={upload.id} upload={upload} />
      ))}

      {slashCommand && slashItems.length > 0 && (
        <TaskSlashMenu
          items={slashItems}
          selectedIndex={Math.min(slashSelectedIndex, slashItems.length - 1)}
          position={{ top: 28, left: 0 }}
          onSelectIndex={(index) => {
            setSlashSelectedIndex(index);
            if (slashStateRef.current) {
              slashStateRef.current = { ...slashStateRef.current, selectedIndex: index };
            }
          }}
          onSelectItem={(item) => {
            if (editor) {
              handleSelectSlashItem(editor, slashCommand, item);
            }
          }}
        />
      )}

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
