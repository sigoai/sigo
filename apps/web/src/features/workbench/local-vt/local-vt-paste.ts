// Image paste and file-upload handoff for a local terminal pane (ADR-0027, ADR-0028):
// both flows bind their receipts to one foreground mount and one control epoch, so they live apart
// from the key/mouse input encoding in `local-vt-input.ts`.
import {
  checkTerminalImageSize,
  ImagePasteFailure,
  terminalImageNotice,
  terminalImagePasteResult,
} from "@sigo/terminals/client";
import {
  terminalImageTypeSchema,
  type FileUploadStatus,
  type PasteResult,
} from "@sigo/terminals/contract";

import {
  TerminalFileControlChange,
  type FileLandingResult,
  type GuardedPasteOptions,
  type GuardedPasteResult,
  type TerminalControlSnapshot,
  type TerminalFileUploadBinding,
  type ViewerConnection,
} from "../terminal-session-types.ts";
import { TAKE_RECEIPT_TIMEOUT_MS } from "./channel-mount.ts";
import type { LocalMount } from "./local-channel.ts";
import type { LocalVtAttention } from "./local-vt-attention.ts";

export interface PastePorts {
  /** Element the terminal view is mounted on: only key releases pass through while hidden (inert / hidden). */
  readonly element: HTMLElement;
  readonly viewer: ViewerConnection;
  readonly attention: LocalVtAttention;
  readonly mount: () => LocalMount | undefined;
  /** Backing core or machine target disconnected (SIGO-257/259): block all input except key releases and skip takeover. */
  readonly paused: () => boolean;
  /** Guarded single-line paste over the terminal data channel, owned by the input layer. */
  readonly guardedPaste: (
    text: string,
    options?: GuardedPasteOptions,
  ) => Promise<GuardedPasteResult>;
}

export class LocalVtPaste {
  readonly #ports: PastePorts;
  /** Pending image pastes awaiting result from Host daemon. */
  readonly #pastes = new Map<number, (result: PasteResult | "unknown") => void>();
  readonly #files = new Map<number, (status: FileUploadStatus) => void>();

  constructor(ports: PastePorts) {
    this.#ports = ports;
  }

  /**
   * Image paste (ADR-0027): user-initiated paste counts as intentional input and takes control first just like keys.
   * Cancels any unsubmitted paste when `signal` aborts (pane switch, blur, or subsequent action).
   */
  readonly pasteImage = async (
    image: Blob,
    bracketed: boolean,
    signal: AbortSignal,
    isCurrent: () => boolean,
  ) => {
    checkTerminalImageSize(image.size);
    const type = terminalImageTypeSchema.safeParse(image.type);
    if (!type.success) return terminalImagePasteResult("invalid");
    const data = new Uint8Array(await image.arrayBuffer());
    signal.throwIfAborted();
    const target = this.#ports.mount();
    if (!target || !isCurrent() || this.#ports.paused())
      return terminalImagePasteResult("rejected");
    this.#ports.attention.takeForInput();
    const pasteId = target.pasteImage(type.data, bracketed, data);
    const result = await new Promise<PasteResult | "unknown">((resolve) => {
      this.#pastes.set(pasteId, resolve);
      signal.addEventListener(
        "abort",
        () => {
          if (this.#pastes.has(pasteId)) target.cancelPaste(pasteId);
        },
        { once: true },
      );
    });
    // Path may already be written to the terminal (SIGO-260): report unknown outcome and do not resend.
    if (result === "unknown") throw new ImagePasteFailure(terminalImageNotice.unknown);
    return terminalImagePasteResult(result);
  };

  /** Bind upload and final insertion to one foreground mount and one control epoch. */
  readonly bindFileUpload = (
    expected: TerminalControlSnapshot,
    outer: AbortSignal,
    originFocus?: Element,
  ): TerminalFileUploadBinding | undefined => {
    const { viewer, attention, mount, paused, element } = this.#ports;
    const target = mount();
    const pane = element.closest('[data-slot="pane-card"]') ?? element;
    const { inputRevision, visibilityRevision } = viewer;
    const visible = () =>
      target === mount() &&
      pane.isConnected &&
      pane.contains(element) &&
      viewer.visible &&
      viewer.inputRevision === inputRevision &&
      viewer.visibilityRevision === visibilityRevision &&
      !paused() &&
      !element.closest("[inert], [hidden]");
    const initial = attention.controlSnapshot();
    if (
      !target ||
      !visible() ||
      (originFocus !== undefined && document.activeElement !== originFocus) ||
      initial.owner === "other" ||
      expected.owner !== initial.owner ||
      expected.epoch !== initial.epoch ||
      (initial.owner === "self" && !attention.ownsInput()) ||
      outer.aborted ||
      viewer.signal.aborted
    )
      return undefined;

    viewer.cancelClipboard?.();
    const lifetime = new AbortController();
    const signal = AbortSignal.any([outer, lifetime.signal, viewer.signal]);
    const cancel = () => lifetime.abort();
    const detach = () => {
      if (viewer.cancelClipboard === cancel) delete viewer.cancelClipboard;
    };
    viewer.cancelClipboard = cancel;
    signal.addEventListener("abort", detach, { once: true });
    window.addEventListener("blur", cancel, { signal });
    originFocus?.addEventListener("blur", cancel, { signal });
    document.addEventListener(
      "visibilitychange",
      () => {
        if (document.hidden) cancel();
      },
      { signal },
    );
    document.addEventListener(
      "focusin",
      (event) => {
        if (
          event.target instanceof Node &&
          event.target !== document.body &&
          !pane.contains(event.target)
        )
          cancel();
      },
      { signal },
    );
    let epoch = initial.owner === "self" && attention.ownsInput() ? initial.epoch : undefined;
    const valid = () =>
      !signal.aborted &&
      visible() &&
      epoch !== undefined &&
      attention.ownsInput() &&
      attention.controlSnapshot().epoch === epoch;
    const cancelForControl = () => {
      lifetime.abort(
        new TerminalFileControlChange(attention.waitForOtherControl(TAKE_RECEIPT_TIMEOUT_MS)),
      );
    };
    let takeId: number | undefined;
    let settleControl: (() => void) | undefined;
    attention.watchControl((event) => {
      if (!event || !visible()) {
        cancel();
        return;
      }
      const current = attention.controlSnapshot();
      if (epoch !== undefined) {
        if (!valid()) cancelForControl();
      } else if (current.owner === "other") {
        cancelForControl();
      } else if (takeId === undefined) {
        if (current.owner !== initial.owner || current.epoch !== initial.epoch) cancelForControl();
      } else if (event.takeId === takeId) {
        if (event.take !== "taken" || !attention.ownsInput()) {
          cancelForControl();
          return;
        }
        epoch = current.epoch;
        settleControl?.();
      }
    }, signal);
    const holdControl = async () => {
      if (epoch !== undefined || signal.aborted || !visible()) return;
      takeId = attention.takeForInput();
      if (takeId === undefined) return;
      await new Promise<void>((resolve) => {
        const timeout = window.setTimeout(cancel, TAKE_RECEIPT_TIMEOUT_MS);
        const finish = () => {
          window.clearTimeout(timeout);
          signal.removeEventListener("abort", finish);
          settleControl = undefined;
          resolve();
        };
        settleControl = finish;
        signal.addEventListener("abort", finish, { once: true });
      });
    };
    return {
      signal,
      getControlSnapshot: () => attention.controlSnapshot(),
      upload: async (file, onProgress) => {
        try {
          await holdControl();
          const data = new Uint8Array(await file.arrayBuffer());
          if (!valid() || epoch === undefined) return { result: "rejected" };
          return await this.#uploadFile(target, file.name, epoch, data, onProgress, signal);
        } catch {
          return { result: signal.aborted ? "rejected" : "failed" };
        }
      },
      insert: async (text) => {
        await holdControl();
        if (!valid() || epoch === undefined) return { status: "aborted", reason: "taken_over" };
        detach();
        return this.#ports.guardedPaste(text, { expectedControl: initial, heldEpoch: epoch });
      },
      dispose: cancel,
    };
  };

  #uploadFile(
    target: LocalMount,
    name: string,
    epoch: number,
    data: Uint8Array<ArrayBuffer>,
    onProgress: (received: number) => void,
    signal: AbortSignal,
  ): Promise<FileLandingResult> {
    const pasteId = target.uploadFile(name, epoch, data);
    return new Promise((resolve) => {
      const finish = (result: FileLandingResult) => {
        this.#files.delete(pasteId);
        signal.removeEventListener("abort", cancel);
        resolve(result);
      };
      const cancel = () => {
        target.cancelPaste(pasteId);
        finish({ result: "rejected" });
      };
      this.#files.set(pasteId, (status) => {
        if (status.result === "progress") onProgress(status.received);
        else finish(status);
      });
      signal.addEventListener("abort", cancel, { once: true });
    });
  }

  fileUploaded(pasteId: number, status: FileUploadStatus): void {
    this.#files.get(pasteId)?.(status);
  }

  /** Host daemon returned a result for an image paste. */
  pasted(pasteId: number, result: PasteResult | "unknown"): void {
    this.#pastes.get(pasteId)?.(result);
    this.#pastes.delete(pasteId);
  }

  /** Mount ended: unresolved file-path receipts may already have reached the terminal. */
  settle(): void {
    for (const settle of this.#pastes.values()) settle("rejected");
    this.#pastes.clear();
    for (const settle of this.#files.values()) settle({ result: "rejected" });
    this.#files.clear();
  }
}
