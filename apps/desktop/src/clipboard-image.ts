import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { extname } from "node:path";
import { fileURLToPath } from "node:url";

import {
  MAX_TERMINAL_IMAGE_BYTES,
  terminalImageTypes,
  type TerminalImageType,
} from "@sigo/terminals/contract";
import { clipboard } from "electron";

const imageByExtension = new Map<string, TerminalImageType>([
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".gif", "image/gif"],
  [".webp", "image/webp"],
]);
const MAX_URI_LIST_BYTES = 32 * 1024;

export async function readImageFile(path: string, extraFlags = 0) {
  // Inspect via file descriptor after opening so copying directories, pipes, or growing files cannot block the main process.
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | extraFlags);
  try {
    const { size } = await file.stat().then((stats) => {
      if (!stats.isFile()) throw new Error("Expected a regular file.");
      return stats;
    });
    if (size > MAX_TERMINAL_IMAGE_BYTES) return { kind: "too-large" } as const;
    const bytes = new Uint8Array(size);
    let offset = 0;
    while (offset < size) {
      const { bytesRead } = await file.read(bytes, offset, size - offset, offset);
      if (!bytesRead) throw new Error("File changed while reading.");
      offset += bytesRead;
    }
    return { kind: "bytes", bytes } as const;
  } finally {
    await file.close();
  }
}

export async function readClipboardFilePaths(items: readonly Electron.ClipboardItem[]) {
  const paths: string[] = [];
  for (const item of items) {
    if (!item.types.includes("text/uri-list")) continue;
    const list = await item.getType("text/uri-list");
    if (list.size > MAX_URI_LIST_BYTES) continue;
    for (const line of (await list.text()).split(/\r?\n/)) {
      if (!line.startsWith("file:")) continue;
      try {
        const url = new URL(line);
        if (!url.host) paths.push(fileURLToPath(url));
      } catch {
        // Ignore malformed URI entries and non-file data offered alongside Finder's file URLs.
      }
    }
  }
  return paths;
}

async function readImageReferences(paths: readonly string[]) {
  for (const path of paths) {
    const type = imageByExtension.get(extname(path).toLowerCase());
    if (!type) continue;
    try {
      const image = await readImageFile(path);
      return image.kind === "bytes"
        ? ({ kind: "image", type, bytes: image.bytes } as const)
        : image;
    } catch {
      // If a file was moved or cannot be opened, keep trying other entries from the same copy operation.
    }
  }
}

export async function readTerminalClipboard(includeFiles: boolean) {
  const items = await clipboard.read();
  const paths = includeFiles ? await readClipboardFilePaths(items) : undefined;
  if (paths?.length) return { kind: "files", paths };
  for (const item of items) {
    const type = terminalImageTypes.find((candidate) => item.types.includes(candidate));
    if (!type) continue;
    const image = await item.getType(type);
    return image.size > MAX_TERMINAL_IMAGE_BYTES
      ? { kind: "too-large" }
      : { kind: "image", type, bytes: new Uint8Array(await image.arrayBuffer()) };
  }
  const image = await readImageReferences(paths ?? (await readClipboardFilePaths(items)));
  if (image) return image;
  return { kind: "text", text: await clipboard.readText() };
}
