import {
  TERMINAL_IMAGE_CHUNK_BYTES,
  TERMINAL_RECORDS_FILE_VERSION,
  type FileUploadStatus,
  type UpstreamRecord,
} from "@sigo/terminals/contract";

import type { FromChannel, ToChannel } from "./channel-protocol.ts";

const UPLOAD_WINDOW_BYTES = TERMINAL_IMAGE_CHUNK_BYTES * 8;
const UPLOAD_IDLE_TIMEOUT_MS = 40_000;

type FileUpload = Extract<ToChannel, { t: "fileUpload" }>;

interface PendingFile {
  readonly request: FileUpload;
  sent: number;
  acknowledged: number;
  timer?: ReturnType<typeof setTimeout>;
}

export interface FileUploadPorts {
  readonly revision: () => number | undefined;
  send(record: UpstreamRecord): void;
  post(message: FromChannel): void;
}

// Windowed file upload for one ChannelMount (SIGO-427): chunks go upstream with the held epoch and wait for
// a Host daemon progress receipt per chunk; an idle timeout fails the upload.

export class MountFileUpload {
  readonly #mountId: number;
  readonly #ports: FileUploadPorts;
  readonly #canWrite: (epoch: number) => boolean;
  #file: PendingFile | undefined;

  constructor(mountId: number, ports: FileUploadPorts, canWrite: (epoch: number) => boolean) {
    this.#mountId = mountId;
    this.#ports = ports;
    this.#canWrite = canWrite;
  }

  /** Epoch of the upload in flight, if any. */
  get epoch(): number | undefined {
    return this.#file?.request.epoch;
  }

  upload(request: FileUpload) {
    this.cancel();
    if ((this.#ports.revision() ?? 0) < TERMINAL_RECORDS_FILE_VERSION)
      return this.status(request.pasteId, { result: "unsupported" });
    if (!this.#canWrite(request.epoch)) return this.status(request.pasteId, { result: "rejected" });
    const file: PendingFile = { request, sent: 0, acknowledged: 0 };
    this.#file = file;
    this.#refreshTimer(file);
    this.#sendWindow(file);
  }

  uploaded(status: { pasteId: number } & FileUploadStatus) {
    const file = this.#file;
    if (!file || file.request.pasteId !== status.pasteId) return;
    if (status.result === "progress") {
      if (status.received <= file.acknowledged || status.received > file.sent) return;
      file.acknowledged = status.received;
      this.#refreshTimer(file);
      if (file.sent < file.request.data.length) this.#sendWindow(file);
    } else {
      clearTimeout(file.timer);
      this.#file = undefined;
    }
    this.status(
      status.pasteId,
      status.result === "progress"
        ? { result: status.result, received: status.received }
        : status.result === "done"
          ? { result: status.result, path: status.path }
          : { result: status.result },
    );
  }

  /** Cancel the active upload for this paste; returns whether it belonged to the file upload. */
  cancelPaste(pasteId: number): boolean {
    if (this.#file?.request.pasteId !== pasteId) return false;
    this.cancel();
    return true;
  }

  cancel(result: "rejected" | "failed" = "rejected", notifyHostDaemon = true) {
    const file = this.#file;
    if (!file) return;
    this.#file = undefined;
    clearTimeout(file.timer);
    const { pasteId } = file.request;
    if (notifyHostDaemon)
      this.#ports.send({ kind: "paste_cancel", mountId: this.#mountId, pasteId });
    this.status(pasteId, { result });
  }

  #sendWindow(file: PendingFile) {
    const { pasteId, name, data, epoch } = file.request;
    const total = data.length;
    do {
      const offset = file.sent;
      const chunk = data.subarray(offset, offset + TERMINAL_IMAGE_CHUNK_BYTES);
      this.#ports.send({
        kind: "file_upload",
        mountId: this.#mountId,
        pasteId,
        epoch,
        name,
        total,
        offset,
        data: chunk,
      });
      file.sent += chunk.length;
    } while (file.sent < total && file.sent < file.acknowledged + UPLOAD_WINDOW_BYTES);
  }

  #refreshTimer(file: PendingFile) {
    clearTimeout(file.timer);
    file.timer = setTimeout(() => this.cancel("failed"), UPLOAD_IDLE_TIMEOUT_MS);
  }

  private status(pasteId: number, status: FileUploadStatus) {
    this.#ports.post({ t: "fileUploaded", mountId: this.#mountId, pasteId, status });
  }
}
