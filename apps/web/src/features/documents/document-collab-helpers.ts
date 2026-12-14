import { sanitizeCollabCaretColor } from "@sigo/collab/client";
import type { Editor } from "@tiptap/core";
import type { DecorationAttrs } from "@tiptap/pm/view";

import { uploadWorkspaceAttachment, validateAttachmentFile } from "../tasks/task-attachments.ts";
import type { PendingAttachmentUpload } from "../tasks/task-collab-image.tsx";
import { presenceKeyForUser, type JoinOrderPresencePalette } from "./document-presence.ts";
import {
  filterDocumentSlashItems,
  findDocumentSlashCommand,
  type ActiveDocumentSlashCommand,
  type DocumentSlashItem,
} from "./document-slash-menu.tsx";

// Caret/selection DOM renderers and attachment upload orchestration for Document collaborative editing (Decision 0077).

export const DOCUMENT_SIZE_LIMIT_MESSAGE =
  "This Document has reached the 512 KB size limit. Remove content before adding more.";

export function uploadDocumentImages(options: {
  readonly files: readonly File[];
  readonly readOnly: boolean;
  readonly isOffline: boolean;
  readonly workspaceId: string;
  readonly serviceOrigin: string;
  readonly nextId: () => string;
  readonly getToken: () => Promise<string>;
  readonly getEditor: () => Editor | null;
  readonly setUploads: (
    updater: (prev: readonly PendingAttachmentUpload[]) => readonly PendingAttachmentUpload[],
  ) => void;
  readonly setError: (message: string | null) => void;
}): void {
  const {
    files,
    readOnly,
    isOffline,
    workspaceId,
    serviceOrigin,
    nextId,
    getToken,
    getEditor,
    setUploads,
    setError,
  } = options;
  if (readOnly || files.length === 0) return;
  if (isOffline) {
    setError("Images can only be uploaded while online.");
    return;
  }
  setError(null);
  for (const file of files) {
    const validationError = validateAttachmentFile(file);
    if (validationError) {
      setError(validationError);
      continue;
    }
    const uploadId = nextId();
    const filename = file.name || "pasted-image.png";
    setUploads((prev) => [...prev, { id: uploadId, filename, percent: 15 }]);
    void uploadWorkspaceAttachment({
      serviceOrigin,
      workspaceId,
      file,
      getToken,
      onProgress: (percent) =>
        setUploads((prev) => prev.map((it) => (it.id === uploadId ? { ...it, percent } : it))),
    })
      .then((uploaded) => {
        setUploads((prev) => prev.filter((it) => it.id !== uploadId));
        const ed = getEditor();
        if (ed && !ed.isDestroyed) {
          ed.chain().focus().setImage({ src: uploaded.url, alt: uploaded.filename }).run();
        }
      })
      .catch((error: unknown) => {
        setUploads((prev) => prev.filter((it) => it.id !== uploadId));
        setError(error instanceof Error ? error.message : "Image upload failed.");
      });
  }
}

export function renderDocumentPresenceCaret(
  user: Record<string, unknown>,
  palette: JoinOrderPresencePalette,
): HTMLElement {
  const name = typeof user["name"] === "string" ? user["name"].trim() : "";
  const color = sanitizeCollabCaretColor(palette.colorFor(presenceKeyForUser(user)));
  const cursor = globalThis.document.createElement("span");
  cursor.className = "sigo-collab-caret";
  cursor.style.setProperty("--collab-caret-color", color);
  if (name.length > 0) {
    cursor.setAttribute("role", "img");
    cursor.setAttribute("aria-label", `${name} is editing here`);
    const label = globalThis.document.createElement("span");
    label.className = "sigo-collab-caret-label";
    label.setAttribute("aria-hidden", "true");
    label.textContent = name;
    cursor.appendChild(label);
  }
  return cursor;
}

export interface DocumentSlashState {
  readonly command: ActiveDocumentSlashCommand;
  readonly items: readonly DocumentSlashItem[];
  readonly selectedIndex: number;
}

export function resolveDocumentSlashState(
  editor: Editor,
  readOnly: boolean,
  previous: DocumentSlashState | null,
  dismissedFrom: number | null,
): { readonly next: DocumentSlashState | null; readonly resetDismissed: boolean } {
  const found = readOnly ? null : findDocumentSlashCommand(editor);
  if (!found) return { next: null, resetDismissed: true };
  if (dismissedFrom === found.from) return { next: null, resetDismissed: false };
  const items = filterDocumentSlashItems(found.query);
  if (items.length === 0) return { next: null, resetDismissed: false };
  const selectedIndex =
    previous?.command.from === found.from ? Math.min(previous.selectedIndex, items.length - 1) : 0;
  return { next: { command: found, items, selectedIndex }, resetDismissed: false };
}

export function handleDocumentSlashKeyDown(
  event: KeyboardEvent,
  active: DocumentSlashState | null,
  readOnly: boolean,
  actions: {
    readonly onMoveIndex: (next: number) => void;
    readonly onSelect: (command: ActiveDocumentSlashCommand, item: DocumentSlashItem) => void;
    readonly onDismiss: () => void;
  },
): boolean {
  if (!active || readOnly) return false;
  const { items, selectedIndex, command } = active;
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    const delta = event.key === "ArrowDown" ? 1 : -1;
    actions.onMoveIndex((selectedIndex + delta + items.length) % items.length);
    return true;
  }
  if (event.key === "Enter") {
    event.preventDefault();
    const chosen = items[selectedIndex];
    if (chosen) actions.onSelect(command, chosen);
    return true;
  }
  if (event.key === "Escape") {
    event.preventDefault();
    actions.onDismiss();
    return true;
  }
  return false;
}

export function renderDocumentPresenceSelection(
  user: Record<string, unknown>,
  palette: JoinOrderPresencePalette,
): DecorationAttrs {
  const color = sanitizeCollabCaretColor(palette.colorFor(presenceKeyForUser(user)));
  return {
    nodeName: "span",
    class: "sigo-collab-selection",
    style: `--collab-caret-color: ${color}`,
  };
}
