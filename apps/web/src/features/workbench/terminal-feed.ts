import type { TerminalAction } from "@sigo/terminal-engine/bindings";
import type { VtTerminal } from "@sigo/terminal-engine/parser";
import {
  decodeDownstreamRecord,
  encodeTerminalRecord,
  TERMINAL_RECORDS_VERSION,
  TerminalRecordReader,
  type DownstreamRecord,
  type TerminalReference,
  type TerminalResumeCursor,
  type UpstreamRecord,
} from "@sigo/terminals/contract";

import {
  openChannelPortTransport,
  type StreamTransport,
} from "../environment/stream-channel-transports.ts";
import { ScreenComposer } from "./screen-composer.ts";
import type { TypedInput } from "./terminal-input.ts";
import type {
  TerminalWindow,
  TerminalWorkerCommand,
  TerminalWorkerEvent,
} from "./terminal-port.ts";

export type FeedTerminal = Pick<
  VtTerminal,
  | "write"
  | "resize"
  | "encodeKey"
  | "inputModes"
  | "takeScreen"
  | "history"
  | "takeAnswers"
  | "takeEvents"
  | "free"
>;

interface FeedOptions {
  createTerminal(cols: number, rows: number): FeedTerminal;
  post(event: TerminalWorkerEvent, transfer?: Transferable[]): void;
}

/** The record for one action of the control machine. */
export function actionRecord(
  action: TerminalAction,
  mount: {
    mountId: number;
    reference: TerminalReference;
    clientInstance: string;
    cursor?: TerminalResumeCursor | undefined;
  },
): UpstreamRecord {
  const { mountId, reference, clientInstance, cursor } = mount;
  switch (action.kind) {
    case "mount":
      return {
        kind: "mount",
        mountId,
        clientInstance,
        visible: action.visible,
        reference,
        resume: { ...(cursor && { cursor }) },
      };
    case "take": {
      const { takeId, cols, rows } = action;
      return { kind: "take", mountId, takeId, cols, rows, ...(action.resume && { resume: true }) };
    }
    case "colors":
      return {
        kind: "colors",
        mountId,
        fg: action.foreground,
        bg: action.background,
        cursor: action.cursor,
      };
    case "visibility":
    case "resize":
    case "cell":
    case "input":
    case "reply":
    case "unmount":
      return { ...action, mountId };
  }
}

/**
 * Input records sent before the computer has confirmed the first of them. The channel holds 128
 * messages, so a large paste goes out at the speed the program reads it.
 */
const UNCONFIRMED_INPUTS = 16;
const NO_BYTES = new Uint8Array(0);

/**
 * One terminal inside its Worker: records in, packed screens out. It parses each message before it
 * asks the channel for the next one, and holds one screen until the page has drawn the last one.
 */
export class TerminalFeed {
  readonly #options: FeedOptions;
  readonly #composer = new ScreenComposer();
  #terminal: FeedTerminal;
  #grid = { cols: 80, rows: 24 };
  #transport: StreamTransport | undefined;
  #reference: TerminalReference | undefined;
  #clientInstance = "";
  #mountId = 0;
  #cursor: TerminalResumeCursor | undefined;
  #hasOutput = false;
  #window: TerminalWindow | undefined;
  #changed = false;
  #drawing = false;
  /** Actions behind an input that waits for confirmations. */
  #waiting: TerminalAction[] = [];
  #unconfirmed = 0;

  constructor(options: FeedOptions) {
    this.#options = options;
    this.#terminal = options.createTerminal(this.#grid.cols, this.#grid.rows);
  }

  handle(command: TerminalWorkerCommand, port?: MessagePort): void {
    switch (command.kind) {
      case "open":
        if (port) this.#open(port, command);
        return;
      case "send":
        this.#waiting.push(...command.actions);
        this.#sendWaiting();
        return;
      case "type":
        this.#type(command.input);
        return;
      case "window":
        this.#window = command.window;
        this.#changed = true;
        break;
      case "drawn":
        this.#drawing = false;
        break;
      case "redraw":
        this.#composer.reset();
        this.#changed = this.#hasOutput;
        this.#drawing = false;
        break;
      case "close":
        this.#disconnect();
        this.#terminal.free();
        return;
    }
    this.#show();
  }

  #disconnect(): void {
    const transport = this.#transport;
    this.#transport = undefined;
    this.#waiting = [];
    this.#unconfirmed = 0;
    transport?.close();
  }

  #open(
    port: MessagePort,
    { reference, clientInstance }: Extract<TerminalWorkerCommand, { kind: "open" }>,
  ): void {
    this.#disconnect();
    this.#reference = reference;
    this.#clientInstance = clientInstance;
    const reader = new TerminalRecordReader(decodeDownstreamRecord);
    const transport = openChannelPortTransport(port, {
      open() {},
      message: (bytes) => {
        if (this.#transport !== transport) return;
        try {
          for (const record of reader.push(bytes)) this.#receive(record);
        } catch {
          // A broken stream cannot be read further; the page opens a new one from the last cursor.
          transport.close();
          return;
        }
        this.#show();
      },
      close: (reason) => {
        if (this.#transport !== transport) return;
        this.#transport = undefined;
        this.#options.post({ kind: "closed", reason });
      },
    });
    this.#transport = transport;
  }

  #type(input: TypedInput): void {
    const key = input.kind === "key" ? this.#terminal.encodeKey(input.press) : NO_BYTES;
    this.#options.post({ kind: "typed", input, key, modes: this.#terminal.inputModes() });
  }

  #sendWaiting(): void {
    let sent = 0;
    for (const action of this.#waiting) {
      if (action.kind === "mount") this.#unconfirmed = 0;
      if (action.kind === "input") {
        if (this.#unconfirmed >= UNCONFIRMED_INPUTS) break;
        this.#unconfirmed += 1;
      }
      this.#send(action);
      sent += 1;
    }
    this.#waiting.splice(0, sent);
  }

  #send(action: TerminalAction): void {
    if (!this.#reference) return;
    if (action.kind === "mount") this.#mountId += 1;
    const mount = {
      mountId: this.#mountId,
      reference: this.#reference,
      clientInstance: this.#clientInstance,
      cursor: this.#cursor,
    };
    this.#transport?.send(encodeTerminalRecord(actionRecord(action, mount)));
  }

  #receive(record: DownstreamRecord): void {
    if (record.kind === "hello")
      return this.#options.post({
        kind: "hello",
        supported: record.version === TERMINAL_RECORDS_VERSION,
      });
    // Records of an earlier mount may still arrive after a remount.
    if (record.kind === "end" || record.mountId !== this.#mountId) return;
    switch (record.kind) {
      case "mounted":
        return this.#options.post({ kind: "mounted" });
      case "unmounted":
        return this.#options.post({ kind: "unmounted", reason: record.reason });
      case "control":
        return this.#options.post({ kind: "control", record });
      case "size":
        this.#grid = { cols: record.cols, rows: record.rows };
        this.#terminal.resize(record.cols, record.rows);
        this.#changed = true;
        return this.#options.post({ kind: "size", ...this.#grid });
      case "input_receipt":
        this.#unconfirmed = Math.max(0, this.#unconfirmed - 1);
        this.#sendWaiting();
        return;
      case "resume_started":
        this.#cursor = { id: record.id, offset: record.offset };
        if (record.snapshot && this.#hasOutput) this.#restart();
        return;
      case "output":
        this.#write(record.data);
        return;
      default:
    }
  }

  /** The computer no longer has the bytes after our cursor and sends the whole output again. */
  #restart(): void {
    this.#terminal.free();
    this.#terminal = this.#options.createTerminal(this.#grid.cols, this.#grid.rows);
    this.#composer.reset();
    this.#hasOutput = false;
  }

  #write(data: Uint8Array): void {
    this.#terminal.write(data);
    if (this.#cursor) this.#cursor.offset += data.byteLength;
    this.#hasOutput = true;
    this.#changed = true;
    // These answer programs that ask for images, which this browser does not show.
    this.#terminal.takeAnswers();
    this.#terminal.takeEvents();
  }

  #show(): void {
    if (!this.#window || !this.#changed || !this.#hasOutput || this.#drawing) return;
    this.#changed = false;
    this.#drawing = true;
    const screen = this.#composer.take(this.#terminal, this.#window);
    const { info, rows, cells, extras } = screen.update;
    this.#options.post({ kind: "screen", screen }, [
      info.buffer,
      rows.buffer,
      cells.buffer,
      extras.buffer,
    ]);
  }
}
