import { readFile, stat } from "fs/promises";

import { type Accessor, type PasteEvent, Picker, signal } from "nsh";
import { SigoChat } from "sigo-native";

import {
  type ChatImageFailure,
  type ChatImageOutcome,
  parseImageOutcome,
} from "./action-outcomes.ts";
import type { ComposerAttachmentVm } from "./types.ts";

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

/** Said of files turned away before the session client sees them, as `ImageFailureKind::Invalid`. */
const NOT_ATTACHABLE: ChatImageFailure = {
  status: "failed",
  reason: "invalid",
  title: "The image was not attached",
  message: "Only PNG, JPEG, GIF or WebP images up to 8 MiB can be attached.",
};
/** Said when the file or the native side fails without an answer, as `ImageFailureKind::Failed`. */
const NOT_UPLOADED: ChatImageFailure = {
  status: "failed",
  reason: "failed",
  title: "The image was not attached",
  message: "The image did not upload. Try again.",
};

/** Why an image is not in the composer: one sentence, and why or what to do. */
export type ChatImageProblem = Pick<ChatImageFailure, "title" | "message">;

export interface ChatAttachmentsOptions {
  /** The open session, or the pane when none is open yet: the native side then answers `not_open`. */
  readonly session: () => string;
  /** An image is ready or was removed, so a message may no longer wait for it. */
  readonly onSettled: () => void;
  /** An image is not attached; `id` names it when it already had a thumbnail. */
  readonly onFailed: (failure: ChatImageProblem, id?: string) => void;
}

export interface ChatAttachments {
  readonly items: Accessor<readonly ComposerAttachmentVm[]>;
  readonly pick: () => void;
  /** Attaches the images of a paste; false when there are none and the paste is plain text. */
  readonly paste: (event: PasteEvent) => boolean;
  /** Takes an image out of the composer and cancels its upload. */
  readonly remove: (id: string) => void;
  /** Takes the images of a sent message out of the composer. */
  readonly clearSent: (ids: readonly string[]) => void;
  /** Puts the images of a message the agent handed back ahead of the attached ones. */
  readonly restore: (references: readonly string[]) => void;
  readonly dispose: () => void;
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
  const items = signal<readonly ComposerAttachmentVm[]>([]);
  /** Thumbnails of the last sent message by reference, in case the agent hands it back. */
  let sentPreviews = new Map<string, string>();
  let lastId = 0;

  const nextId = () => `image-${++lastId}`;
  const find = (id: string) => items().find((item) => item.id === id);
  const patch = (id: string, change: Partial<ComposerAttachmentVm>) =>
    items.update((all) => all.map((item) => (item.id === id ? { ...item, ...change } : item)));
  const drop = (id: string) => {
    const preview = find(id)?.preview;
    items.update((all) => all.filter((item) => item.id !== id));
    if (preview) URL.revokeObjectURL(preview);
  };

  const transfer = async (
    id: string,
    read: () => Promise<Blob | undefined>,
  ): Promise<ChatImageOutcome> => {
    const image = await read();
    if (!image) return NOT_ATTACHABLE;
    const bytes = await image.bytes();
    if (!find(id)) return { status: "cancelled" };
    patch(id, { preview: URL.createObjectURL(image) });
    return parseImageOutcome(await SigoChat.uploadImage(options.session(), id, image.type, bytes));
  };

  const attach = async (read: () => Promise<Blob | undefined>) => {
    const id = nextId();
    items.update((all) => [...all, { id, preview: null, reference: null }]);
    let outcome: ChatImageOutcome;
    try {
      outcome = await transfer(id, read);
    } catch {
      // An unreadable file, a rejected call or an unreadable reply: the image is not attached.
      outcome = NOT_UPLOADED;
    }
    // Removed, or the pane closed: nothing to explain.
    if (!find(id)) return;
    if (outcome.status === "uploaded") {
      patch(id, { reference: outcome.path });
      options.onSettled();
      return;
    }
    drop(id);
    if (outcome.status === "failed") options.onFailed(outcome, id);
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
      options.onFailed({
        title: "The file picker did not open",
        message: "Paste the image instead.",
      });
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
    const item = find(id);
    if (!item) return;
    drop(id);
    if (item.reference === null) SigoChat.cancelImage(options.session(), id);
    options.onSettled();
  };

  const releaseSentPreviews = () => {
    for (const preview of sentPreviews.values()) URL.revokeObjectURL(preview);
    sentPreviews = new Map();
  };

  const clearSent = (ids: readonly string[]) => {
    releaseSentPreviews();
    for (const { id, reference, preview } of items()) {
      if (ids.includes(id) && reference && preview) sentPreviews.set(reference, preview);
    }
    items.update((all) => all.filter((item) => !ids.includes(item.id)));
  };

  const restore = (references: readonly string[]) => {
    const restored = references.map((reference) => {
      const preview = sentPreviews.get(reference) ?? null;
      sentPreviews.delete(reference);
      return { id: nextId(), preview, reference };
    });
    items.update((all) => [...restored, ...all]);
  };

  const dispose = () => {
    releaseSentPreviews();
    for (const { preview } of items()) if (preview) URL.revokeObjectURL(preview);
    items.set([]);
  };

  return { items, pick: () => void pick(), paste, remove, clearSent, restore, dispose };
}
