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
import { InputUplink } from "./input-uplink.ts";
import { ScreenComposer } from "./screen-composer.ts";
import type { TypedInput } from "./terminal-input.ts";
import type {
  RecordAction,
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
  action: RecordAction,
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
  /** Lines held before the output was sent again; the computer may hold fewer now. */
  #linesBefore = 0;
  #lines = 0;
  #window: TerminalWindow | undefined;
  #changed = false;
  #drawing = false;
  readonly #uplink: InputUplink;

  constructor(options: FeedOptions) {
    this.#options = options;
    this.#terminal = options.createTerminal(this.#grid.cols, this.#grid.rows);
    this.#uplink = new InputUplink({
      transmit: (action) => this.#send(action),
      lost: (openPaste) => options.post({ kind: "input-lost", openPaste }),
      programPastes: () => this.#terminal.inputModes().bracketedPaste,
    });
  }

  handle(command: TerminalWorkerCommand, port?: MessagePort): void {
    switch (command.kind) {
      case "open":
        if (port) this.#open(port, command);
        return;
      case "send":
        this.#uplink.send(command.actions);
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
    this.#uplink.reset();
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
        this.#uplink.reset();
        this.#options.post({ kind: "closed", reason });
      },
    });
    this.#transport = transport;
  }

  #type(input: TypedInput): void {
    const key = input.kind === "key" ? this.#terminal.encodeKey(input.press) : NO_BYTES;
    this.#options.post({ kind: "typed", input, key, modes: this.#terminal.inputModes() });
  }

  #send(action: RecordAction): void {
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
        this.#uplink.reset();
        return this.#options.post({ kind: "unmounted", reason: record.reason });
      case "control":
        this.#uplink.control(record.owner === "self" ? record.epoch : undefined);
        return this.#options.post({ kind: "control", record });
      case "size":
        this.#grid = { cols: record.cols, rows: record.rows };
        this.#terminal.resize(record.cols, record.rows);
        this.#changed = true;
        return;
      case "moved": {
        const { seq, cols, rows } = record;
        return this.#options.post({ kind: "moved", seq, cols, rows });
      }
      case "input_receipt":
        return this.#uplink.receipt(
          record.seq,
          record.result === "accepted" || record.reason === "outcome_unknown",
        );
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
    this.#uplink.outputReplayed();
    this.#linesBefore = Math.max(this.#linesBefore, this.#lines);
    this.#terminal.free();
    this.#terminal = this.#options.createTerminal(this.#grid.cols, this.#grid.rows);
    this.#composer.reset();
    this.#hasOutput = false;
  }

  #write(data: Uint8Array): void {
    this.#terminal.write(data);
    this.#uplink.output(data);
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
    const taken = this.#composer.take(this.#terminal, this.#window);
    this.#lines = taken.total;
    if (taken.total >= this.#linesBefore) this.#linesBefore = 0;
    const screen = this.#linesBefore > 0 ? { ...taken, trimmed: true } : taken;
    const { info, rows, cells, extras } = screen.update;
    this.#options.post({ kind: "screen", screen }, [
      info.buffer,
      rows.buffer,
      cells.buffer,
      extras.buffer,
    ]);
  }
}
