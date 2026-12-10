import { ImagePasteFailure } from "@sigo/terminals/client";
import {
  MAX_TERMINAL_IMAGE_BYTES,
  terminalImageTypes,
  terminalImageTypeSchema,
  type TerminalImageType,
} from "@sigo/terminals/contract";
import { z } from "zod";

import type { DesktopWorkbench } from "../desktop/desktop-workbench.ts";
import type { TerminalUploadItem } from "../files/terminal-file-upload.ts";

const clipboardBytes = z
  .instanceof(Uint8Array)
  .refine((value) => value.byteLength <= MAX_TERMINAL_IMAGE_BYTES);
const rejectedFileKind = z.enum(["folder", "too-large", "unavailable"]);
const clipboardFile = z.union([
  z.object({
    kind: z.literal("file"),
    id: z.uuid(),
    name: z.string(),
    size: z.number().int().min(0).max(MAX_TERMINAL_IMAGE_BYTES),
  }),
  z.object({ kind: rejectedFileKind, name: z.string() }),
]);
const nativeFile = z.union([
  z.object({ kind: z.literal("bytes"), bytes: clipboardBytes }),
  z.object({ kind: z.enum(["too-large", "unavailable"]) }),
]);
const nativePaste = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("text"), text: z.string() }),
  z.object({ kind: z.literal("too-large") }),
  z.object({ kind: z.literal("files"), paths: z.array(z.string()).min(1) }),
  z.object({
    kind: z.literal("file-selection"),
    selectionId: z.uuid(),
    items: z.array(clipboardFile).min(1),
  }),
  z.object({
    kind: z.literal("image"),
    type: terminalImageTypeSchema,
    bytes: clipboardBytes,
  }),
]);

export type TerminalClipboardContent =
  | string
  | Blob
  | { kind: "files"; paths: readonly string[] }
  | { kind: "file-selection"; items: readonly TerminalUploadItem[] };

export function userTerminalClipboard(desktop: DesktopWorkbench | undefined) {
  if (desktop) {
    const native = desktop.clipboard;
    if (!native) return;
    return {
      async read(mode: boolean | "upload"): Promise<TerminalClipboardContent> {
        const result = nativePaste.parse(await native.read(mode));
        if (result.kind === "text") return result.text;
        if (result.kind === "files") return result;
        if (result.kind === "file-selection") {
          const items = result.items.map((item): TerminalUploadItem => {
            if (item.kind !== "file") return item;
            return {
              kind: "clipboard-file",
              name: item.name,
              size: item.size,
              async read() {
                const file = nativeFile.parse(await native.readFile(result.selectionId, item.id));
                if (file.kind !== "bytes") return file;
                if (file.bytes.byteLength !== item.size) return { kind: "unavailable" };
                return { kind: "file", file: new File([new Uint8Array(file.bytes)], item.name) };
              },
            };
          });
          return { kind: "file-selection", items };
        }
        if (result.kind === "too-large")
          throw new ImagePasteFailure("Could not upload image. Images must be 8 MiB or smaller.");
        return new Blob([new Uint8Array(result.bytes)], { type: result.type });
      },
      writeText: (text: string) => native.writeText(text),
    };
  }
  const clipboard = navigator.clipboard;
  if (!clipboard) return;
  return {
    async read(): Promise<string | Blob> {
      if (!clipboard.read) return clipboard.readText();
      const items = await clipboard.read();
      for (const item of items) {
        const type = terminalImageTypes.find((candidate) => item.types.includes(candidate));
        if (type) return item.getType(type);
      }
      const text = items.find((item) => item.types.includes("text/plain"));
      return text ? (await text.getType("text/plain")).text() : "";
    },
    writeText: (text: string) => clipboard.writeText(text),
  };
}

const typeByExtension: Record<string, TerminalImageType> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
};

export function clipboardEventImage(data: DataTransfer | null) {
  for (const file of data?.files ?? []) {
    const type = terminalImageTypeSchema.safeParse(file.type);
    if (type.success) return file;
    if (file.type && file.type !== "application/octet-stream") continue;
    const extension = file.name.split(".").at(-1)?.toLowerCase();
    const inferred =
      extension && Object.hasOwn(typeByExtension, extension) && typeByExtension[extension];
    if (inferred) return file.slice(0, file.size, inferred);
  }
}

export function clipboardFailure(
  action: "copy" | "paste",
  desktop: boolean,
  reason: "unavailable" | "failed",
): string {
  const label = action === "copy" ? "copy" : "paste";
  const access = action === "copy" ? "write to" : "read from";
  const failure =
    reason === "unavailable"
      ? `This host cannot ${access} the system clipboard.`
      : `Could not ${access} the system clipboard. Check permissions.`;
  const fallback = desktop ? "Try the system Edit menu" : "Try the terminal context menu";
  const systemPaste =
    !desktop && action === "paste"
      ? ` You can also use the system paste shortcut (${/Mac|iPhone|iPad/.test(navigator.userAgent) ? "⌘V" : "Ctrl+V"}) in terminal input.`
      : "";
  return `Could not ${label}. ${failure} ${fallback} to ${label}.${systemPaste}`;
}
