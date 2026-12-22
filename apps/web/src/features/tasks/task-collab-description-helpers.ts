import type { CollabAwarenessUser, CollabDocumentSession } from "@sigo/collab/client";
import type { Editor } from "@tiptap/core";

export interface CollabTiptapSurfaceProps {
  readonly isBrief: boolean;
  readonly onConvertSelection?:
    | ((selection: readonly import("@sigo/collab/schema").SelectedDescriptionEntry[]) => void)
    | undefined;
  readonly session: CollabDocumentSession;
  readonly workspaceId: string;
  readonly serviceOrigin: string;
  readonly isOffline: boolean;
  readonly readOnly: boolean;
  readonly getToken: () => Promise<string>;
  readonly awarenessUser: CollabAwarenessUser | undefined;
  readonly sizeLimitWarning: string | null;
  readonly onSizeLimitWarningChange: (warning: string | null) => void;
  readonly initialUploads?:
    | readonly import("./task-collab-image.tsx").PendingAttachmentUpload[]
    | undefined;
  readonly initialSlashOpen?: boolean | undefined;
  readonly focusRestoreKey?: string | undefined;
}

export function sizeLimitWarningFor(isBrief: boolean): string {
  const label = isBrief ? "Brief" : "Description";
  return `${label} reached the 512 KB limit. Remove some content before adding more.`;
}

export function taskDescriptionPlaceholder(isBrief: boolean, readOnly: boolean): string {
  if (isBrief) return "Write a brief... type / for blocks";
  return readOnly
    ? "No description yet."
    : "Add description... type / for blocks or - [ ] for a checklist";
}

export const textEncoder = new TextEncoder();

export function extractImageFiles(dataTransfer: DataTransfer | null | undefined): File[] {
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

export function measureSlashMenuPosition(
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
