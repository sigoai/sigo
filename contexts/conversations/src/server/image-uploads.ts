import type { TerminalImageType, TerminalReference } from "@sigo/terminals/contract";

import {
  CONVERSATIONS_MAX_IMAGE_UPLOADS,
  type ConversationImageFailure,
  type ConversationsRequest,
  type ConversationsResponse,
} from "../contract.ts";

// Images pasted into the Chat composer (decision 0090), uploaded in slices and saved next to the terminal like
// terminal image paste (ADR-0027). Slices must arrive in order; anything else fails the upload. Saving returns the
// path quoted for the terminal's shell, which the composer puts in front of the message it sends.

/** What stands for a saved image in a message (its quoted path, or a Chat bridge's `[Image 1]`), or why it was not saved. */
export type ChatImageOutcome = { readonly path: string } | ConversationImageFailure;

/**
 * Saves a finished image on the terminal's computer; returns the quoted path or why it was not saved. With `agent`
 * (a Chat bridge whose agent takes images), an image that passes the same checks goes to it instead.
 */
export type SaveChatImage = (
  reference: TerminalReference,
  type: TerminalImageType,
  bytes: Buffer,
  signal: AbortSignal,
  agent?: (type: TerminalImageType, bytes: Uint8Array) => Promise<ChatImageOutcome>,
) => Promise<ChatImageOutcome>;

type ImageSlice = Extract<ConversationsRequest, { op: "image" }>;

interface Upload {
  readonly id: number;
  readonly seq: number;
  readonly reference: TerminalReference;
  readonly type: TerminalImageType;
  readonly bytes: Buffer;
  received: number;
}

export class ChatImageUploads {
  readonly #save: SaveChatImage | undefined;
  readonly #reply: (frame: ConversationsResponse) => void;
  readonly #lifetime = new AbortController();
  readonly #uploads = new Map<string, Upload>();

  constructor(save: SaveChatImage | undefined, reply: (frame: ConversationsResponse) => void) {
    this.#save = save;
    this.#reply = reply;
  }

  /** A slice for the subscription `slice.id`, whose terminal is `reference` (undefined when it is not open). */
  receive(slice: ImageSlice, reference: TerminalReference | undefined): void {
    const { id, seq } = slice;
    const key = `${id}:${seq}`;
    let upload = this.#uploads.get(key);
    if (slice.offset === 0) {
      if (upload) return this.#fail(upload, "failed");
      if (!reference) return this.#reply({ id, op: "image_failed", seq, reason: "not_open" });
      if (!this.#save) return this.#reply({ id, op: "image_failed", seq, reason: "forbidden" });
      if (this.#uploads.size >= CONVERSATIONS_MAX_IMAGE_UPLOADS)
        return this.#reply({ id, op: "image_failed", seq, reason: "unavailable" });
      upload = {
        id,
        seq,
        reference,
        type: slice.type,
        bytes: Buffer.alloc(slice.total),
        received: 0,
      };
      this.#uploads.set(key, upload);
    }
    // Cancelled or already failed: later slices are dropped quietly.
    if (!upload) return;
    const data = Buffer.from(slice.data, "base64");
    if (
      slice.offset !== upload.received ||
      slice.total !== upload.bytes.length ||
      slice.type !== upload.type ||
      upload.received + data.length > upload.bytes.length
    )
      return this.#fail(upload, "failed");
    data.copy(upload.bytes, upload.received);
    upload.received += data.length;
    if (!slice.last) return;
    this.#uploads.delete(key);
    if (upload.received !== upload.bytes.length) return this.#fail(upload, "failed");
    void this.#finish(upload, this.#save);
  }

  /** The user removed the image: forget it without a reply. */
  cancel(id: number, seq: number): void {
    this.#uploads.delete(`${id}:${seq}`);
  }

  /** The subscription `id` stopped: its unfinished uploads go with it. */
  drop(id: number): void {
    for (const [key, upload] of this.#uploads) if (upload.id === id) this.#uploads.delete(key);
  }

  close(): void {
    this.#lifetime.abort();
    this.#uploads.clear();
  }

  async #finish(upload: Upload, save: SaveChatImage | undefined): Promise<void> {
    if (!save) return;
    const { id, seq } = upload;
    const outcome = await save(
      upload.reference,
      upload.type,
      upload.bytes,
      this.#lifetime.signal,
    ).catch(() => "failed" as const);
    if (this.#lifetime.signal.aborted) return;
    this.#reply(
      typeof outcome === "string"
        ? { id, op: "image_failed", seq, reason: outcome }
        : { id, op: "image_saved", seq, path: outcome.path },
    );
  }

  #fail(upload: Upload, reason: ConversationImageFailure): void {
    this.#uploads.delete(`${upload.id}:${upload.seq}`);
    this.#reply({ id: upload.id, op: "image_failed", seq: upload.seq, reason });
  }
}
