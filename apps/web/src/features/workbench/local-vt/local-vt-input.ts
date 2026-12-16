// Input layer for a local terminal pane (main thread, ADR-0028): keys are encoded with the main-thread libghostty encoder
// using the current mode in SAB, then written directly to the data channel; when lacking input ownership, take control first
// and queue subsequent bytes in the channel worker after the ack (ADR-0016 revision).
// Mouse reporting is encoded only when this client holds control (SIGO-288); image paste is handed off whole to the data channel,
// and Host daemon writes the path by generation after saving to disk (ADR-0027).
import type { TerminalInput, TerminalMouseEvent } from "@sigo/terminal-view";
import {
  MAX_TERMINAL_INPUT_CHUNK_BYTES,
  type FileUploadStatus,
  type PasteResult,
} from "@sigo/terminals/contract";
import type { Dispatch, SetStateAction } from "react";

import { isDevHudEnabled, latencyTracer } from "../../dev-hud/dev-hud-runtime.ts";
import {
  encodeGuardedPasteBytes,
  hasControlChangedToOther,
} from "../../files/files-send-to-terminal.ts";
import type {
  GuardedPasteOptions,
  GuardedPasteResult,
  TerminalControlSnapshot,
  ViewerConnection,
} from "../terminal-session-types.ts";
import { TERMINAL_TYPED } from "../terminal-typed.ts";
import type { LocalChannel, LocalMount } from "./local-channel.ts";
import type { LocalVtAttention } from "./local-vt-attention.ts";
import { LocalVtPaste } from "./local-vt-paste.ts";
import type { ScreenModel } from "./screen-model.ts";

/** Legacy edit keys (when kitty keyboard protocol is off, Option/Ctrl edit combos emit these bytes). */
const LEGACY_EDIT_BYTES = {
  "word-left": "\x1bb",
  "word-right": "\x1bf",
  "delete-word": "\x17",
  "line-start": "\x01",
  "line-end": "\x05",
  "delete-line": "\x15",
} as const;

const encoder = new TextEncoder();

export interface InputPorts {
  /** Element the terminal view is mounted on: only key releases pass through while hidden (inert / hidden). */
  readonly element: HTMLElement;
  readonly channel: LocalChannel;
  readonly viewer: ViewerConnection;
  readonly attention: LocalVtAttention;
  readonly mount: () => LocalMount | undefined;
  readonly model: () => ScreenModel | undefined;
  readonly setError: Dispatch<SetStateAction<string>>;
  /** Backing core or machine target disconnected (SIGO-257/259): block all input except key releases and skip takeover. */
  readonly paused: () => boolean;
  readonly reconnecting: () => boolean;
  readonly local: boolean;
}

export class LocalVtInput {
  readonly #ports: InputPorts;
  /** Image pastes and file uploads bound to this pane's mount. */
  readonly #paste: LocalVtPaste;
  /** Pending guarded text pastes awaiting receipt from Host daemon (SIGO-431). */
  readonly #guarded = new Map<
    number,
    {
      resolve: (result: "accepted" | "aborted" | "unknown") => void;
      unknownIfDisconnected: boolean;
    }
  >();

  constructor(ports: InputPorts) {
    this.#ports = ports;
    this.#paste = new LocalVtPaste({ ...ports, guardedPaste: this.guardedPaste });
  }

  /** Input delivered from the terminal view. */
  readonly input = (input: TerminalInput): void => {
    const model = this.#ports.model();
    const { kind, key } = input;
    // Once the pane is hidden (switched to another tab), only key releases pass through so pressed keys still deliver a release to the original terminal.
    if (
      !model ||
      (key?.action !== "release" &&
        ((this.#ports.paused() && !this.#ports.reconnecting()) ||
          this.#ports.element.closest("[inert], [hidden]")))
    )
      return;
    if (kind === "mouse") return this.#mouse(input, model);
    const { attention } = this.#ports;
    if (kind === "wheel" && !attention.ownsInput()) return;
    // Subsequent key presses, text, or pastes take priority: cancel any unsubmitted image paste (ADR-0027). Releases excluded (paste shortcut release follows paste).
    if ((kind === "key" && key?.action !== "release") || kind === "text" || kind === "paste")
      this.#ports.viewer.cancelClipboard?.();
    if (key) return this.#key(key, model, input.at);
    // Pasted text (already bracketed per DEC 2004) and IME-committed text: write raw UTF-8.
    this.write(encoder.encode(input.data), undefined, kind === "text" || kind === "paste");
  };

  /** Pointer-derived input is not intentional input (GLOSSARY "takeover"): send only when holding control, encoded with the program's current reporting mode. */
  #mouse({ mouse }: TerminalInput, model: ScreenModel) {
    if (!mouse || !this.#ports.attention.ownsInput()) return;
    const bytes = this.#ports.channel.mouse.encode(mouse, model.mouseModes());
    if (bytes.byteLength) this.#ports.mount()?.input(bytes);
  }

  /** The matched press and release belong to one observing screen click. Queue them together. */
  readonly screenClick = (press: TerminalMouseEvent, release: TerminalMouseEvent): void => {
    const { attention, channel, element, model, mount, paused, viewer } = this.#ports;
    const stream = mount();
    const screen = model();
    const target = attention.inputGrid();
    if (
      !stream ||
      !screen ||
      !target ||
      !viewer.visible ||
      paused() ||
      element.closest("[inert], [hidden]")
    )
      return;
    const modes = screen.mouseModes();
    const encode = (event: TerminalMouseEvent) =>
      channel.mouse.encode(
        {
          ...event,
          x: Math.min(event.x, target.cols * event.cellWidth - 0.001),
          y: Math.min(event.y, target.rows * event.cellHeight - 0.001),
        },
        modes,
      );
    const down = encode(press);
    const up = encode(release);
    viewer.cancelClipboard?.();
    attention.takeForInput();
    if (down.byteLength) stream.input(down);
    if (up.byteLength) stream.input(up);
  };

  #key(key: NonNullable<TerminalInput["key"]>, model: ScreenModel, at?: number) {
    const { attention, channel } = this.#ports;
    // Without input ownership, key releases and repeats are not new intentional input: do not take control or send (repeats of an old key must not steal control back after another client took over).
    // While our own takeover is still awaiting ack, queue as usual: press is already queued after the ack, so release must follow.
    if (
      key.action !== "press" &&
      !attention.ownsInput() &&
      !attention.taking &&
      !this.#ports.reconnecting()
    )
      return;
    const modes = model.keyModes();
    const legacy =
      key.legacyEdit && modes.kittyFlags === 0 && key.action !== "release"
        ? LEGACY_EDIT_BYTES[key.legacyEdit]
        : undefined;
    this.write(
      legacy ? encoder.encode(legacy) : channel.keys.encode(key, modes),
      key.action === "release" ? undefined : at,
      key.action !== "release" && !/^(?:Shift|Control|Alt|Meta)(?:Left|Right)?$/.test(key.code),
    );
  }

  /** Focus change: notify the local channel first to boost parse priority (SIGO-323); report focus sequence if DEC 1004 is enabled and we hold control. */
  focus(focused: boolean, model: ScreenModel): void {
    if (focused) this.#ports.mount()?.focus();
    if (this.#ports.attention.ownsInput() && model.getMode(1004))
      this.write(encoder.encode(focused ? "\x1b[I" : "\x1b[O"));
  }

  write(bytes: Uint8Array, at?: number, typed = false): void {
    const mount = this.#ports.mount();
    if (!bytes.byteLength || !mount) return;
    if (typed) this.#ports.element.dispatchEvent(new Event(TERMINAL_TYPED, { bubbles: true }));
    if (this.#ports.reconnecting()) {
      mount.input(bytes);
      return;
    }
    this.#ports.attention.takeForInput();
    const trace =
      at !== undefined && isDevHudEnabled()
        ? latencyTracer().begin(mount, at, this.#ports.local)
        : undefined;
    mount.input(bytes, trace === undefined ? undefined : { id: trace, local: this.#ports.local });
  }

  /**
   * Guarded single-line paste over the terminal data channel (ADR-0028, Decision 0012, SIGO-431):
   * - Encodes sanitized single-line UTF-8 bytes (never Enter, bracketed when DEC 2004 is enabled).
   * - Aborts cleanly if another device took control after `options.expectedControl` was captured.
   * - Performs implicit takeover when Observing (steady state), and never retries/steals on concurrent rejection.
   */
  readonly guardedPaste = async (
    text: string,
    options?: GuardedPasteOptions,
  ): Promise<GuardedPasteResult> => {
    const target = this.#ports.mount();
    const model = this.#ports.model();
    if (!target || !model || this.#ports.paused()) {
      return { status: "aborted", reason: "unavailable" };
    }
    const current = this.#ports.attention.controlSnapshot();
    const heldEpoch = options?.heldEpoch;
    if (
      (heldEpoch !== undefined &&
        (!this.#ports.attention.ownsInput() || current.epoch !== heldEpoch)) ||
      hasControlChangedToOther(options?.expectedControl, current)
    ) {
      return {
        status: "aborted",
        reason: "taken_over",
        ...(current.holder && { holder: current.holder }),
      };
    }
    const bytes = encodeGuardedPasteBytes(text, model.getMode(2004));
    if (bytes.byteLength === 0) return { status: "aborted", reason: "unavailable" };
    if (heldEpoch !== undefined && bytes.byteLength > MAX_TERMINAL_INPUT_CHUNK_BYTES) {
      return { status: "aborted", reason: "too_large" };
    }
    this.#ports.viewer.cancelClipboard?.();
    if (heldEpoch === undefined) this.#ports.attention.takeForInput();
    const guardedId = target.guardedInput(bytes, heldEpoch);
    const outcome = await new Promise<"accepted" | "aborted" | "unknown">((resolve) => {
      this.#guarded.set(guardedId, {
        resolve,
        unknownIfDisconnected: heldEpoch !== undefined,
      });
    });
    if (outcome === "accepted") return { status: "sent" };
    if (outcome === "unknown") return { status: "unknown" };
    const after = this.#ports.attention.controlSnapshot();
    return {
      status: "aborted",
      reason: "taken_over",
      ...(after.holder && { holder: after.holder }),
    };
  };

  /** Host daemon/worker settled a guarded paste input. */
  guardedSettled(guardedId: number, result: "accepted" | "aborted" | "unknown"): void {
    this.#guarded.get(guardedId)?.resolve(result);
    this.#guarded.delete(guardedId);
  }

  /** Image paste: delegated to the paste/file handoff, exposed for the channel wiring. */
  readonly pasteImage = (
    image: Blob,
    bracketed: boolean,
    signal: AbortSignal,
    isCurrent: () => boolean,
  ) => this.#paste.pasteImage(image, bracketed, signal, isCurrent);

  /** File upload binding: delegated to the paste/file handoff. */
  readonly bindFileUpload = (
    expected: TerminalControlSnapshot,
    outer: AbortSignal,
    originFocus?: Element,
  ) => this.#paste.bindFileUpload(expected, outer, originFocus);

  fileUploaded(pasteId: number, status: FileUploadStatus): void {
    this.#paste.fileUploaded(pasteId, status);
  }

  /** Host daemon returned a result for an image paste. */
  pasted(pasteId: number, result: PasteResult | "unknown"): void {
    this.#paste.pasted(pasteId, result);
  }

  /** Mount ended: unresolved file-path receipts may already have reached the terminal. */
  settlePastes(): void {
    this.#paste.settle();
    for (const pending of this.#guarded.values())
      pending.resolve(pending.unknownIfDisconnected ? "unknown" : "aborted");
    this.#guarded.clear();
  }
}
