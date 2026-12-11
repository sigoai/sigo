import { randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import { basename } from "node:path";

import { MAX_TERMINAL_IMAGE_BYTES } from "@sigo/terminals/contract";
import { clipboard } from "electron";
import { z } from "zod";

import {
  readBoundedFile,
  readClipboardFilePaths,
  readTerminalClipboard,
  type ClipboardFileIdentity,
} from "./clipboard-image.ts";

export const terminalClipboardMode = z.union([z.boolean(), z.literal("upload")]).default(false);
export const clipboardFileId = z.uuid();

type ClipboardFile = ClipboardFileIdentity & { readonly path: string };
type ClipboardItem =
  | { kind: "file"; id: string; name: string; size: number }
  | { kind: "folder" | "too-large" | "unavailable"; name: string };

async function describeFile(
  path: string,
  files: Map<string, ClipboardFile>,
): Promise<ClipboardItem> {
  const name = basename(path) || path;
  try {
    const info = await stat(path);
    if (info.isDirectory()) return { kind: "folder", name };
    if (info.isFile()) {
      if (info.size > MAX_TERMINAL_IMAGE_BYTES) return { kind: "too-large", name };
      const id = randomUUID();
      files.set(id, { path, dev: info.dev, ino: info.ino, size: info.size });
      return { kind: "file", id, name, size: info.size };
    }
  } catch {
    // Missing or unreadable references are reported per item so other selected files can proceed.
  }
  return { kind: "unavailable", name };
}

/** Only the focused workbench window can redeem one item at a time from its current clipboard selection. */
export function createTerminalClipboard() {
  let revision = 0;
  let selection:
    | {
        id: string;
        paths: readonly string[];
        files: Map<string, ClipboardFile>;
        readingFile: boolean;
      }
    | undefined;

  function invalidate() {
    revision++;
    selection = undefined;
  }

  return {
    invalidate,
    async read(mode: z.infer<typeof terminalClipboardMode>) {
      invalidate();
      const pending = revision;
      const content = await readTerminalClipboard(mode !== false);
      if (mode !== "upload" || content.kind !== "files") return content;

      const files = new Map<string, ClipboardFile>();
      const items: ClipboardItem[] = [];
      for (const path of content.paths) {
        if (pending !== revision) throw new Error("Clipboard selection changed.");
        items.push(await describeFile(path, files));
      }
      if (pending !== revision) throw new Error("Clipboard selection changed.");
      const id = randomUUID();
      selection = { id, paths: content.paths, files, readingFile: false };
      return { kind: "file-selection", selectionId: id, items } as const;
    },
    async readFile(selectionId: string, itemId: string) {
      const snapshot = selection?.id === selectionId ? selection : undefined;
      const file = snapshot?.files.get(itemId);
      if (!snapshot || !file || snapshot.readingFile) return { kind: "unavailable" } as const;

      snapshot.readingFile = true;
      snapshot.files.delete(itemId);
      try {
        const current = await readClipboardFilePaths(await clipboard.read());
        if (snapshot !== selection) return { kind: "unavailable" } as const;
        if (
          !snapshot.paths.every((path, index) => path === current[index]) ||
          current.length !== snapshot.paths.length
        ) {
          invalidate();
          return { kind: "unavailable" } as const;
        }
        const content = await readBoundedFile(file.path, 0, file);
        return snapshot === selection ? content : ({ kind: "unavailable" } as const);
      } catch {
        // File movement, replacement or an OS clipboard rejection only fails the requested item.
        return { kind: "unavailable" } as const;
      } finally {
        snapshot.readingFile = false;
      }
    },
  };
}
