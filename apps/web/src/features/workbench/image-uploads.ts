import type { TerminalAction, TerminalMachine } from "@sigo/terminal-engine/bindings";
import {
  checkTerminalImageSize,
  ImagePasteFailure,
  terminalImageNotice,
  terminalImagePasteResult,
} from "@sigo/terminals/client";
import {
  TERMINAL_IMAGE_CHUNK_BYTES,
  terminalImageTypeSchema,
  type PasteResult,
  type TerminalImageType,
} from "@sigo/terminals/contract";

import type { ImageAction } from "./terminal-port.ts";

/**
 * Chunks sent before the computer has confirmed the first of them. More would only wait in the
 * channel, in front of the keys that the user types meanwhile.
 */
const UNCONFIRMED_CHUNKS = 4;
const SPACE = new TextEncoder().encode(" ");

/** Images on their way to the program. */
export interface ImageUploadProgress {
  /** Which image of `count` is sent now, from 1. */
  readonly current: number;
  readonly count: number;
}

export interface ImageUploadState {
  readonly imageUpload: ImageUploadProgress | undefined;
  /** Why the last image did not reach the program, and what to do. */
  readonly imageNotice: string | undefined;
}

type Source = "clipboard" | "drop";

interface Waiting {
  readonly file: File;
  readonly type: TerminalImageType;
  readonly source: Source;
}

interface Upload extends Waiting {
  readonly pasteId: number;
  /** In memory only, until the upload ends. */
  bytes?: Uint8Array;
  offset: number;
  /** The control it is sent under. An upload never continues under another one. */
  epoch?: number;
  readonly unconfirmed: Set<number>;
}

interface Options {
  readonly machine: Pick<TerminalMachine, "state" | "take" | "imageChunkReady">;
  readonly send: (actions: readonly TerminalAction[]) => void;
  readonly transmit: (action: ImageAction) => void;
  readonly type: (bytes: Uint8Array) => void;
  /** The page has a stream to the computer, or its first one is on the way. */
  readonly connected: () => boolean;
  readonly changed: (state: Partial<ImageUploadState>) => void;
}

/**
 * Sends pasted and dropped images to the computer, which writes each one to a file and pastes its
 * path at the cursor (ADR-0027). Images go one at a time and in order. The control machine numbers
 * the chunks together with the keys, so typing goes on. Nothing is sent again by itself.
 */
export class ImageUploads {
  readonly #options: Options;
  #waiting: Waiting[] = [];
  #upload: Upload | undefined;
  #done = 0;
  #lastPasteId = 0;
  /** What the user reads when the computer refuses the upload. */
  #refusal = terminalImageNotice.controlLost;

  constructor(options: Options) {
    this.#options = options;
  }

  /** Takes control when the pane is Observing. */
  add(files: readonly File[], source: Source): void {
    if (!this.#options.connected())
      return this.#options.changed({ imageNotice: terminalImageNotice.unavailable });
    let notice: string | undefined;
    for (const file of files) {
      const type = terminalImageTypeSchema.safeParse(file.type);
      try {
        if (!file.type.startsWith("image/"))
          throw new ImagePasteFailure(terminalImageNotice.otherFile);
        if (!type.success) throw new ImagePasteFailure(terminalImageNotice.invalid);
        checkTerminalImageSize(file.size);
        this.#waiting.push({ file, type: type.data, source });
      } catch (error) {
        notice ??= noticeOf(error);
      }
    }
    this.#options.changed({ imageNotice: notice });
    if (this.#waiting.length === 0) return;
    this.#options.send(this.#options.machine.take());
    if (this.#upload) this.#publish();
    else this.#next();
  }

  cancel(): void {
    const upload = this.#upload;
    if (upload?.epoch !== undefined)
      this.#options.transmit({ kind: "paste_cancel", pasteId: upload.pasteId });
    this.#stop();
  }

  /** Control changed. */
  control(): void {
    const upload = this.#upload;
    if (!upload) return;
    const { state } = this.#options.machine;
    if (state.kind === "controlled" && (upload.epoch ?? state.epoch) === state.epoch)
      return this.#pump(upload);
    // The computer still answers for an image that it has completely.
    if (state.kind === "taking" || state.kind === "mounting" || isSent(upload)) return;
    this.#stop(this.#refusal);
  }

  /** The computer got one chunk, or refused it. */
  receipt(seq: number, accepted: boolean): void {
    const upload = this.#upload;
    if (!upload?.unconfirmed.delete(seq)) return;
    if (accepted) this.#pump(upload);
    else this.#stop(this.#refusal);
  }

  result(pasteId: number, result: PasteResult): void {
    const upload = this.#upload;
    if (upload?.pasteId !== pasteId) return;
    try {
      if (terminalImagePasteResult(result) === "unsent") return this.#stop(this.#refusal);
      // Dropped files leave a space after each path, ready for the next word (decision 0111).
      if (upload.source === "drop" || this.#waiting.length > 0) this.#options.type(SPACE);
    } catch (error) {
      this.#options.changed({ imageNotice: noticeOf(error) });
    }
    this.#next();
  }

  /** The computer ends the upload of a pane that nobody sees. */
  hidden(): void {
    const upload = this.#upload;
    if (!upload) return;
    if (isSent(upload)) this.#refusal = terminalImageNotice.hidden;
    else this.#stop(terminalImageNotice.hidden);
  }

  /** The stream or its mount ended. The path of a complete image may have arrived. */
  lost(): void {
    const upload = this.#upload;
    if (upload) this.#stop(isSent(upload) ? terminalImageNotice.unknown : terminalImageNotice.lost);
  }

  #stop(imageNotice?: string): void {
    this.#waiting = [];
    this.#upload = undefined;
    this.#done = 0;
    this.#options.changed({ imageUpload: undefined, imageNotice });
  }

  #next(): void {
    if (this.#upload) this.#done += 1;
    const next = this.#waiting.shift();
    if (!next) {
      this.#upload = undefined;
      this.#done = 0;
      return this.#options.changed({ imageUpload: undefined });
    }
    this.#lastPasteId += 1;
    this.#refusal = terminalImageNotice.controlLost;
    const upload = {
      ...next,
      pasteId: this.#lastPasteId,
      offset: 0,
      unconfirmed: new Set<number>(),
    };
    this.#upload = upload;
    this.#publish();
    void this.#read(upload);
  }

  #publish(): void {
    const current = this.#done + 1;
    this.#options.changed({ imageUpload: { current, count: current + this.#waiting.length } });
  }

  async #read(upload: Upload): Promise<void> {
    try {
      upload.bytes = new Uint8Array(await upload.file.arrayBuffer());
    } catch {
      // The file was moved or changed after it was dropped.
      if (this.#upload !== upload) return;
      this.#options.changed({ imageNotice: terminalImageNotice.unreadable });
      return this.#next();
    }
    if (this.#upload === upload) this.#pump(upload);
  }

  #pump(upload: Upload): void {
    const { machine, transmit } = this.#options;
    const { bytes, pasteId, type, unconfirmed } = upload;
    if (!bytes) return;
    while (upload.offset < bytes.byteLength && unconfirmed.size < UNCONFIRMED_CHUNKS) {
      const number = machine.imageChunkReady().find((action) => action.kind === "imageChunk");
      if (!number) return;
      const { epoch, seq } = number;
      if ((upload.epoch ??= epoch) !== epoch) return this.#stop(terminalImageNotice.controlLost);
      const { offset } = upload;
      const data = bytes.slice(offset, offset + TERMINAL_IMAGE_CHUNK_BYTES);
      upload.offset += data.byteLength;
      unconfirmed.add(seq);
      transmit({
        kind: "image",
        pasteId,
        epoch,
        seq,
        imageType: type,
        total: bytes.byteLength,
        offset,
        last: isSent(upload),
        data,
      });
    }
  }
}

function isSent({ bytes, offset }: Upload): boolean {
  return offset === bytes?.byteLength;
}

function noticeOf(error: unknown): string {
  return error instanceof ImagePasteFailure ? error.message : terminalImageNotice.failed;
}
