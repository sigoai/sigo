import { INFO } from "@sigo/terminal-engine/layout";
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
  type MessageTimes,
  type StreamTransport,
} from "../environment/stream-channel-transports.ts";
import { InputUplink } from "./input-uplink.ts";
import { PlacedImages } from "./placed-images.ts";
import { ProgramClipboard } from "./program-clipboard.ts";
import { ScreenComposer } from "./screen-composer.ts";
import type { TypedInput } from "./terminal-input.ts";
import { readLines } from "./terminal-lines.ts";
import type {
  RecordAction,
  TerminalWindow,
  TerminalWorkerCommand,
  TerminalWorkerEvent,
} from "./terminal-port.ts";

export type FeedTerminal = Pick<
  VtTerminal,
  | "writeCounting"
  | "resize"
  | "setCellSize"
  | "encodeKey"
  | "encodeMouse"
  | "inputModes"
  | "takeScreen"
  | "placements"
  | "image"
  | "history"
  | "search"
  | "takeAnswers"
  | "takeEvents"
  | "free"
>;

type Command<Kind extends TerminalWorkerCommand["kind"]> = Extract<
  TerminalWorkerCommand,
  { kind: Kind }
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
    /** The program asks for bracketed paste now. */
    bracketed: () => boolean;
  },
): UpstreamRecord {
  const { mountId, reference, clientInstance, cursor, bracketed } = mount;
  switch (action.kind) {
    case "mount":
      return {
        kind: "mount",
        mountId,
        clientInstance,
        visible: action.visible,
        reference,
        grid: { cols: action.cols, rows: action.rows },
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
    case "image":
      return { ...action, mountId, bracketed: bracketed() };
    case "paste_cancel":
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
/** How long a stream stays open for the answer that the computer knows the person left. */
const LEAVE_DEADLINE_MS = 1_000;

const sameWindow = (one: TerminalWindow | undefined, other: TerminalWindow): boolean =>
  one?.top === other.top && one.rows === other.rows;

/**
 * One terminal inside its Worker: records in, packed screens out. It parses each message before it
 * asks the channel for the next one, and holds one screen until the page has drawn the last one.
 */
export class TerminalFeed {
  readonly #options: FeedOptions;
  readonly #composer = new ScreenComposer();
  readonly #images = new PlacedImages();
  #terminal: FeedTerminal;
  #grid = { cols: 80, rows: 24 };
  #cell = { cellWidth: 0, cellHeight: 0 };
  #transport: StreamTransport | undefined;
  #reference: TerminalReference | undefined;
  #clientInstance = "";
  #mountId = 0;
  #cursor: TerminalResumeCursor | undefined;
  #hasOutput = false;
  /** Lines held before the output was sent again; the computer may hold fewer now. */
  #heldBefore = 0;
  #held = 0;
  #window: TerminalWindow | undefined;
  /** Image chunks that the computer did not answer yet. */
  readonly #chunks = new Set<number>();
  #changed = false;
  #drawing = false;
  /** The lines dropped so far: the number of the oldest one kept. */
  #dropped = 0;
  /** What gives every line another number when it changes. */
  #numbered = "";
  #numbering = 0;
  #output = 0;
  /** Of the first output that the page has not got yet. */
  #times: MessageTimes | undefined;
  readonly #clipboard = new ProgramClipboard();
  readonly #uplink: InputUplink;
  /** The computer was told to unmount and did not answer yet. */
  #unmounting = false;
  #ended = () => {};
  /** Resolves after `close`, once this end of the stream may go. */
  readonly closed = new Promise<void>((resolve) => (this.#ended = resolve));
  #deadline: ReturnType<typeof setTimeout> | undefined;

  constructor(options: FeedOptions) {
    this.#options = options;
    this.#terminal = options.createTerminal(this.#grid.cols, this.#grid.rows);
    this.#uplink = new InputUplink({
      transmit: (action) => this.#send(action),
      lost: (openPaste) => options.post({ kind: "input-lost", openPaste }),
      programPastes: this.#programPastes,
    });
  }

  readonly #programPastes = (): boolean => this.#terminal.inputModes().bracketedPaste;

  handle(command: TerminalWorkerCommand, port?: MessagePort): void {
    switch (command.kind) {
      case "open":
        if (port) this.#open(port, command);
        return;
      case "send":
        if (command.actions.some(({ kind }) => kind === "unmount")) this.#unmounting = true;
        this.#uplink.send(command.actions);
        return;
      case "type":
        this.#type(command.input);
        return;
      case "mouse":
        this.#mouse(command);
        return;
      case "lines":
        this.#lines(command);
        return;
      case "search":
        this.#search(command);
        return;
      case "window":
        // Every key reports the window again. A screen for it would use up the frame's one draw at
        // once, and the echo would wait for the next frame.
        if (sameWindow(this.#window, command.window)) return;
        this.#window = command.window;
        this.#changed = true;
        break;
      case "cell":
        this.#cell = { cellWidth: command.cellWidth, cellHeight: command.cellHeight };
        this.#terminal.setCellSize(command.cellWidth, command.cellHeight);
        this.#changed = true;
        break;
      case "drawn":
        this.#drawing = false;
        break;
      case "redraw":
        this.#composer.reset();
        this.#images.reset();
        this.#changed = this.#hasOutput;
        this.#drawing = false;
        break;
      case "close":
        // A stream that closes at once could drop what is still on its way through the channel.
        if (this.#transport && this.#unmounting)
          this.#deadline = setTimeout(() => this.#close(), LEAVE_DEADLINE_MS);
        else this.#close();
        return;
    }
    this.#show();
  }

  /** Nothing uses the terminal after this. */
  #close(): void {
    clearTimeout(this.#deadline);
    this.#deadline = undefined;
    this.#disconnect();
    this.#terminal.free();
    this.#ended();
  }

  #disconnect(): void {
    const transport = this.#transport;
    this.#transport = undefined;
    this.#uplink.reset();
    this.#chunks.clear();
    transport?.close();
  }

  #open(port: MessagePort, { reference, clientInstance }: Command<"open">): void {
    this.#disconnect();
    this.#reference = reference;
    this.#clientInstance = clientInstance;
    const reader = new TerminalRecordReader(decodeDownstreamRecord);
    const transport = openChannelPortTransport(port, {
      open() {},
      message: (bytes, times) => {
        if (this.#transport !== transport) return;
        const { arrivedAt, sentAt } = times;
        const output = this.#output;
        try {
          for (const record of reader.push(bytes)) {
            this.#receive(record);
            if (this.#transport !== transport) return;
          }
        } catch {
          // A broken stream cannot be read further; the page opens a new one from the last cursor.
          transport.close();
          return;
        }
        if (this.#output !== output) this.#times ??= { arrivedAt, sentAt };
        this.#show();
      },
      close: (reason) => {
        if (this.#transport !== transport) return;
        this.#transport = undefined;
        this.#uplink.reset();
        this.#options.post({ kind: "closed", reason });
        if (this.#deadline) this.#close();
      },
    });
    this.#transport = transport;
  }

  #type(input: TypedInput): void {
    const key = input.kind === "key" ? this.#terminal.encodeKey(input.press) : NO_BYTES;
    this.#options.post({ kind: "typed", input, key, modes: this.#terminal.inputModes() });
  }

  #mouse({ report, press, cellWidth, cellHeight }: Command<"mouse">): void {
    this.#terminal.setCellSize(cellWidth, cellHeight);
    const bytes = this.#terminal.encodeMouse(report);
    if (bytes.byteLength > 0) this.#options.post({ kind: "mouse", bytes, press });
  }

  #lines({ id, first, last, whole }: Command<"lines">): void {
    const dropped = this.#dropped;
    const read = readLines(this.#terminal, { first: first - dropped, last: last - dropped, whole });
    this.#composer.reset();
    const lines = { ...read, top: read.top + dropped };
    this.#options.post({ kind: "lines", id, lines }, [lines.cells.buffer, lines.extras.buffer]);
  }

  #search({ id, query, caseSensitive, limit }: Command<"search">): void {
    const { total, matches } = this.#terminal.search(query, { caseSensitive, limit });
    const packed = Uint32Array.from(
      matches.flatMap(({ start, end }) => [
        start.y + this.#dropped,
        start.x,
        end.y + this.#dropped,
        end.x,
      ]),
    );
    const found = { total, matches: packed };
    this.#options.post({ kind: "matches", id, found }, [packed.buffer]);
  }

  #send(action: RecordAction): void {
    if (!this.#reference) return;
    if (action.kind === "mount") this.#mountId += 1;
    if (action.kind === "image") this.#chunks.add(action.seq);
    const mount = {
      mountId: this.#mountId,
      reference: this.#reference,
      clientInstance: this.#clientInstance,
      cursor: this.#cursor,
      bracketed: this.#programPastes,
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
        this.#unmounting = false;
        if (this.#deadline) return this.#close();
        this.#uplink.reset();
        this.#chunks.clear();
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
      case "paste": {
        const { pasteId, result } = record;
        return this.#options.post({ kind: "image-result", pasteId, result });
      }
      case "input_receipt":
        if (this.#chunks.delete(record.seq)) {
          const accepted = record.result === "accepted";
          return this.#options.post({ kind: "image-receipt", seq: record.seq, accepted });
        }
        if (record.result === "accepted") this.#clipboard.answered();
        return this.#uplink.receipt(
          record.seq,
          record.result === "accepted" || record.reason === "outcome_unknown",
        );
      case "resume_started":
        this.#cursor = { id: record.id, offset: record.offset };
        this.#clipboard.replaying();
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
    this.#heldBefore = Math.max(this.#heldBefore, this.#held);
    this.#terminal.free();
    this.#terminal = this.#options.createTerminal(this.#grid.cols, this.#grid.rows);
    this.#terminal.setCellSize(this.#cell.cellWidth, this.#cell.cellHeight);
    this.#composer.reset();
    this.#images.reset();
    this.#hasOutput = false;
    this.#dropped = 0;
    this.#numbered = "";
  }

  #write(data: Uint8Array): void {
    this.#dropped += this.#terminal.writeCounting(data);
    this.#output += 1;
    this.#uplink.output(data);
    if (this.#cursor) this.#cursor.offset += data.byteLength;
    this.#hasOutput = true;
    this.#changed = true;
    const text = this.#clipboard.output(this.#terminal.takeEvents(), performance.now());
    if (text !== undefined) this.#options.post({ kind: "copied", text });
    // A question in stored output had its answer long ago.
    const answers = this.#terminal.takeAnswers();
    if (answers.length > 0 && this.#clipboard.live)
      this.#options.post({ kind: "answers", answers });
  }

  #show(): void {
    if (!this.#window || !this.#changed || !this.#hasOutput || this.#drawing) return;
    this.#changed = false;
    this.#drawing = true;
    const first = this.#dropped;
    const { top } = this.#window;
    const composed = this.#composer.take(this.#terminal, {
      ...this.#window,
      top: top === "latest" ? top : Math.max(0, top - first),
    });
    const { info, rows, cells, extras } = composed.update;
    const numbered = `${info[INFO.cols]}:${info[INFO.altScreen]}`;
    if (numbered !== this.#numbered) this.#numbering += 1;
    this.#numbered = numbered;
    this.#held = composed.total;
    if (composed.total >= this.#heldBefore) this.#heldBefore = 0;
    const screen = {
      ...composed,
      trimmed: composed.trimmed || this.#heldBefore > 0,
      top: composed.top + first,
      first,
      numbering: this.#numbering,
      output: this.#output,
      images: this.#images.take(this.#terminal, composed),
      times: this.#times,
    };
    this.#times = undefined;
    this.#options.post({ kind: "screen", screen }, [
      info.buffer,
      rows.buffer,
      cells.buffer,
      extras.buffer,
      ...screen.images.pixels.map(({ rgba }) => rgba.buffer),
    ]);
  }
}
