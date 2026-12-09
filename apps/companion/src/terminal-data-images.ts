import {
  openCoreFileTransfer,
  putMachineTerminalFile,
  type CoreObservationRoute,
} from "@sigo/environment/server";
import {
  TERMINAL_IMAGE_MACHINE_PUT_TIMEOUT_MS,
  type PasteResult,
  type TerminalImageType,
  type UpstreamRecord,
} from "@sigo/terminals/contract";

import { validTerminalImage } from "./terminal-image-format.ts";
import { terminalImagePathArgument } from "./terminal-image-path.ts";

// Image paste over the data channel (ADR-0027; moved from terminal host to client + Companion per ADR-0028, SIGO-288).
//
// The client slices the image into <= 32 KiB `image` records (same `pasteId`, increasing `offset`, final slice
// carrying `last` and the current bracketed-paste mode). Companion streams chunks to `herdr-core` as they arrive
// (chunked file RPC for local core; forwarded through host core once complete for `hc machine` targets) without
// blocking the data channel queue so typing and output continue uninterrupted. Once complete, Companion validates
// the format, receives the path on the target machine from core, quotes it for the target platform, writes it to
// the terminal only if the final slice's input-lease epoch is still current (same `TerminalControl.input` path
// as keystrokes), and replies with a `paste` record.
//
// Cancellation (ADR-0027): on client `paste_cancel` (pane switch, focus loss, etc.), subsequent input on this mount,
// unmount, or channel close, any uncommitted paste is cancelled, in-flight core transfers are aborted (`put_abort`),
// and the path is never written.

type ImageRecord = Extract<UpstreamRecord, { kind: "image" }>;

/** Single landing transfer: streams chunks as they arrive; `finish` returns the saved path (and foreground process name for Windows quoting). */
export interface ImageLanding {
  chunk(offset: number, data: Buffer): Promise<void>;
  finish(): Promise<{ path: string; foreground?: string | undefined } | undefined>;
  close(): void;
}

export type OpenImageLanding = (
  route: CoreObservationRoute,
  name: string,
  total: number,
  signal: AbortSignal,
) => Promise<ImageLanding>;

/** File extension for each pasted image type. */
export const terminalImageExtensions: Readonly<Record<TerminalImageType, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
};

/** Max concurrent pastes per mount; additional pastes immediately reply rejected. */
const MAX_PASTES_PER_MOUNT = 4;

/** Default landing: local core writes chunk-by-chunk; machine targets forward the full buffer via host core on finish (with its own timeout). */
export const openImageLanding: OpenImageLanding = async (route, name, total, signal) => {
  const { machine } = route;
  if (machine) {
    const bytes = Buffer.alloc(total);
    return {
      async chunk(offset, data) {
        data.copy(bytes, offset);
      },
      async finish() {
        const deadline = AbortSignal.timeout(TERMINAL_IMAGE_MACHINE_PUT_TIMEOUT_MS);
        return putMachineTerminalFile(
          route.socket,
          { ...route, hostCoreId: machine.hostCoreId, machineName: machine.name },
          name,
          bytes,
          AbortSignal.any([signal, deadline]),
        );
      },
      close() {},
    };
  }
  const file = await openCoreFileTransfer(
    route.socket,
    route.coreId,
    route.address,
    name,
    total,
    route,
    signal,
  );
  return {
    chunk: (offset, data) => file.chunk(offset, data),
    finish: () => file.finish(),
    close: () => file.close(),
  };
};

export interface MountImagePorts {
  readonly open: OpenImageLanding;
  /** Core instance currently observed by this mount (available after the first observation event). */
  route(): CoreObservationRoute | undefined;
  /** Write path bytes under `epoch`: returns false if `epoch` is no longer the current lease or write fails. */
  write(epoch: number, bytes: Uint8Array): boolean;
  reply(pasteId: number, result: PasteResult): void;
}

interface Paste {
  readonly id: number;
  readonly type: TerminalImageType;
  readonly total: number;
  readonly bytes: Buffer;
  readonly controller: AbortController;
  readonly landing: Promise<ImageLanding>;
  received: number;
  /** Serialize landing writes per chunk; wait for the previous chunk before writing the next. */
  chain: Promise<void>;
  settled: boolean;
}

/** Image pastes on a single mount. */
export class MountImages {
  readonly #ports: MountImagePorts;
  readonly #pastes = new Map<number, Paste>();

  constructor(ports: MountImagePorts) {
    this.#ports = ports;
  }

  receive(record: ImageRecord): void {
    const current = this.#pastes.get(record.pasteId);
    if (record.offset === 0) {
      if (current) return this.#settle(current, "rejected");
      const route = this.#ports.route();
      if (!route) return this.#ports.reply(record.pasteId, "rejected");
      if (this.#pastes.size >= MAX_PASTES_PER_MOUNT)
        return this.#ports.reply(record.pasteId, "rejected");
      this.#start(record, route);
      return;
    }
    if (!current) return;
    if (
      record.offset !== current.received ||
      record.total !== current.total ||
      record.imageType !== current.type
    )
      return this.#settle(current, "failed");
    this.#append(current, record);
  }

  /** Client cancelled this paste. */
  cancel(pasteId: number): void {
    const paste = this.#pastes.get(pasteId);
    if (paste) this.#settle(paste, "rejected");
  }

  /** Chunk of this paste was rejected (stale epoch or no input lease): abort without replying (ack already informed client). */
  drop(pasteId: number): void {
    const paste = this.#pastes.get(pasteId);
    if (!paste) return;
    paste.settled = true;
    this.#abort(paste);
  }

  /** Subsequent input arrived on this mount: cancel all uncommitted pastes (newer user input takes precedence). */
  supersede(): void {
    for (const paste of this.#pastes.values()) this.#settle(paste, "rejected");
  }

  /** Mount or channel ended: cancel without replying. */
  dispose(): void {
    for (const paste of this.#pastes.values()) {
      paste.settled = true;
      this.#abort(paste);
    }
  }

  #start(record: ImageRecord, route: CoreObservationRoute) {
    const controller = new AbortController();
    const landing = this.#ports.open(
      route,
      `sigo-clipboard.${terminalImageExtensions[record.imageType]}`,
      record.total,
      controller.signal,
    );
    // If opening the landing transfer fails, the serialized chain reports and settles it; suppress unhandled rejection here.
    landing.catch(() => undefined);
    const paste: Paste = {
      id: record.pasteId,
      type: record.imageType,
      total: record.total,
      bytes: Buffer.alloc(record.total),
      controller,
      landing,
      received: 0,
      chain: Promise.resolve(),
      settled: false,
    };
    this.#pastes.set(paste.id, paste);
    this.#append(paste, record);
  }

  #append(paste: Paste, record: ImageRecord) {
    const data = Buffer.from(record.data);
    const { offset } = record;
    data.copy(paste.bytes, offset);
    paste.received += data.length;
    paste.chain = paste.chain.then(async () => {
      if (paste.settled) return;
      await (await paste.landing).chunk(offset, data);
    });
    if (record.last) {
      const { epoch, bracketed } = record;
      paste.chain = paste.chain.then(() => this.#finish(paste, epoch, bracketed));
    }
    paste.chain = paste.chain.catch(() => {
      if (!paste.settled) this.#settle(paste, "failed");
    });
  }

  async #finish(paste: Paste, epoch: number, bracketed: boolean) {
    if (paste.settled) return;
    if (!validTerminalImage(paste.bytes, paste.type)) return this.#settle(paste, "invalid");
    const file = await (await paste.landing).finish();
    if (paste.settled) return;
    if (!file) return this.#settle(paste, "failed");
    const argument = terminalImagePathArgument(file.path, file.foreground);
    if (!argument) return this.#settle(paste, "path_invalid");
    const text = bracketed ? `\x1b[200~${argument}\x1b[201~` : argument;
    // Final check before committing the path: write only if the lease epoch still matches the one when paste started (ADR-0027).
    this.#settle(paste, this.#ports.write(epoch, Buffer.from(text)) ? "done" : "rejected");
  }

  #settle(paste: Paste, result: PasteResult) {
    if (paste.settled) return;
    paste.settled = true;
    // After writing, the landing connection is no longer needed; if unwritten, let core discard the incomplete transfer.
    this.#abort(paste);
    this.#ports.reply(paste.id, result);
  }

  #abort(paste: Paste) {
    this.#pastes.delete(paste.id);
    paste.controller.abort();
    void paste.landing.then(
      (landing) => landing.close(),
      () => undefined,
    );
  }
}
