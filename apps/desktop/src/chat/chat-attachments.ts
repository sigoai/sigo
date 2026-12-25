import { readFile, stat } from "fs/promises";

import { type Accessor, type PasteEvent, Picker, signal } from "nsh";

import type { ChatSession } from "./chat-session.ts";

/** Largest image the Host daemon takes; the message field reads no larger pasted file. */
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

const IMAGE_TYPE_BY_EXTENSION: Readonly<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
};
const IMAGE_TYPES = new Set(Object.values(IMAGE_TYPE_BY_EXTENSION));

const NOT_ATTACHABLE = "Only PNG, JPEG, GIF or WebP images up to 8 MiB can be attached.";
const NOT_UPLOADED = "The image did not upload. Try again.";

/** An image of the next message. It has a `path` on the terminal's computer once it is there. */
export interface ChatAttachment {
  readonly id: string;
  readonly preview: string | null;
  readonly path: string | null;
}

export interface ChatAttachmentsOptions {
  readonly put: ChatSession["putImage"];
  /** An image is ready or was removed, so a message may no longer wait for it. */
  readonly onSettled: () => void;
  /** An image is not attached, and why. */
  readonly onFailed: (why: string) => void;
}

export interface ChatAttachments {
  readonly items: Accessor<readonly ChatAttachment[]>;
  readonly pick: () => void;
  /** Attaches the images of a paste; false when there are none and the paste is plain text. */
  readonly paste: (event: PasteEvent) => boolean;
  readonly remove: (id: string) => void;
  /** Takes all images out for a message; `restore` puts them back when it did not go in. */
  readonly take: () => readonly ChatAttachment[];
  /** Puts the images of a message that did not go in back, ahead of newer ones. */
  readonly restore: (images: readonly ChatAttachment[]) => void;
  /** The picture of an image sent from here, by its path without quotes. */
  readonly sentPreview: (path: string) => string | undefined;
  readonly dispose: () => void;
}

/** The path of an uploaded image, which the computer quotes for a shell and a row names as it is. */
export function imagePath(quoted: string): string {
  const inner = /^(['"])(.*)\1$/u.exec(quoted)?.[2];
  return inner === undefined ? quoted : inner.replaceAll("'\\''", "'");
}

function isAttachable(file: Blob): boolean {
  return IMAGE_TYPES.has(file.type) && file.size <= MAX_IMAGE_BYTES;
}

function imageTypeOf(uri: string): string | undefined {
  const extension = /\.([a-z]+)$/iu.exec(new URL(uri).pathname)?.[1];
  return extension && IMAGE_TYPE_BY_EXTENSION[extension.toLowerCase()];
}

/** Reads an image file copied in Finder; NSH lets the app read exactly the pasted path. */
async function readCopiedFile(uri: string, type: string): Promise<Blob | undefined> {
  const path = decodeURIComponent(new URL(uri).pathname);
  if ((await stat(path)).size > MAX_IMAGE_BYTES) return undefined;
  return new Blob([await readFile(path)], { type });
}

/** The images of one pane's composer: each uploads as soon as it is attached (decision 0090). */
export function createChatAttachments(options: ChatAttachmentsOptions): ChatAttachments {
  const items = signal<readonly ChatAttachment[]>([]);
  let lastId = 0;

  const find = (id: string) => items().find((item) => item.id === id);
  const patch = (id: string, change: Partial<ChatAttachment>) =>
    items.update((all) => all.map((item) => (item.id === id ? { ...item, ...change } : item)));
  const drop = (id: string) => {
    const preview = find(id)?.preview;
    items.update((all) => all.filter((item) => item.id !== id));
    if (preview) URL.revokeObjectURL(preview);
  };

  /** Resolves with why the image is not there, or null when it is, or was removed meanwhile. */
  const transfer = async (
    id: string,
    read: () => Promise<Blob | undefined>,
  ): Promise<string | null> => {
    const image = await read();
    if (!image) return NOT_ATTACHABLE;
    const bytes = await image.bytes();
    if (!find(id)) return null;
    patch(id, { preview: URL.createObjectURL(image) });
    // shortcut: an image removed while it uploads still arrives, cancel it when that costs someone
    const { path, refusal } = await options.put(image.type, bytes);
    if (refusal) return refusal.text;
    patch(id, { path });
    return null;
  };

  const attach = async (read: () => Promise<Blob | undefined>) => {
    lastId += 1;
    const id = `image-${lastId}`;
    items.update((all) => [...all, { id, preview: null, path: null }]);
    const why = await transfer(id, read).catch(() => NOT_UPLOADED);
    // Removed, or the pane closed: nothing to explain.
    if (!find(id)) return;
    if (why !== null) {
      drop(id);
      options.onFailed(why);
    }
    options.onSettled();
  };

  /** Attaches the files that can be; says once why the others were not (`null`: not read). */
  const attachFiles = (files: readonly (File | null)[]) => {
    let refused = false;
    for (const file of files) {
      if (file && isAttachable(file)) void attach(() => Promise.resolve(file));
      else refused = true;
    }
    if (refused) options.onFailed(NOT_ATTACHABLE);
  };

  const pick = async () => {
    try {
      const picked = await Picker.pickFiles({
        multiple: true,
        maxSize: MAX_IMAGE_BYTES,
        filters: [{ name: "Images", extensions: Object.keys(IMAGE_TYPE_BY_EXTENSION) }],
      });
      attachFiles(picked.map((each) => each.file));
    } catch {
      options.onFailed("The file picker did not open. Paste the image instead.");
    }
  };

  const paste = (event: PasteEvent) => {
    // Office apps copy a picture of the selected text beside the text: the user copied the text.
    if (event.uris.length === 0 && event.text.trim().length > 0) return false;
    const copied = event.uris.flatMap((uri) => {
      const type = imageTypeOf(uri);
      return type ? [{ uri, type }] : [];
    });
    const files = event.files.filter((file) => file.type.startsWith("image/"));
    const unread = event.tooLarge.filter((file) => file.type.startsWith("image/"));
    if (copied.length + files.length + unread.length === 0) return false;
    for (const { uri, type } of copied) void attach(() => readCopiedFile(uri, type));
    attachFiles([...files, ...unread.map(() => null)]);
    return true;
  };

  const remove = (id: string) => {
    drop(id);
    options.onSettled();
  };

  // shortcut: kept while the pane is open, drop the oldest when someone sends many images
  const sent = new Map<string, string>();
  const take = () => {
    const taken = items();
    items.set([]);
    for (const { path, preview } of taken) {
      if (path && preview) sent.set(imagePath(path), preview);
    }
    return taken;
  };
  const restore = (images: readonly ChatAttachment[]) => items.update((all) => [...images, ...all]);
  const dispose = () => {
    const previews = [...items().map(({ preview }) => preview), ...sent.values()];
    items.set([]);
    for (const preview of new Set(previews)) if (preview) URL.revokeObjectURL(preview);
  };

  return {
    items,
    pick: () => void pick(),
    paste,
    remove,
    take,
    restore,
    sentPreview: (path) => sent.get(path),
    dispose,
  };
}
