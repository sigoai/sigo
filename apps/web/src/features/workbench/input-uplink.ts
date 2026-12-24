import type { TerminalAction } from "@sigo/terminal-engine/bindings";

/**
 * Input records sent before the computer has confirmed the first of them. The channel holds 128
 * messages, so a large paste goes out at the speed the program reads it.
 */
const UNCONFIRMED_INPUTS = 16;
const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";
const PASTE_MODE = "\x1b[?2004";
const latin1 = new TextDecoder("latin1");
/** Ends a paste that was cut off, as input for the control machine. */
export const END_OF_PASTE: Uint8Array<ArrayBuffer> = new TextEncoder().encode(PASTE_END);

type Input = Extract<TerminalAction, { kind: "input" }>;

interface SentInput {
  readonly epoch: number;
  readonly opensPaste: boolean;
  readonly closesPaste: boolean;
}

/**
 * Sends the actions of the control machine in order, and input only as fast as the computer confirms
 * it. It also knows when input was lost, and whether that left the program inside a bracketed paste.
 * Pasted text never holds ESC, so every marker in the input is a real one.
 */
export class InputUplink {
  readonly #transmit: (action: TerminalAction) => void;
  readonly #lost: (openPaste: boolean) => void;
  readonly #programPastes: () => boolean;
  #waiting: TerminalAction[] = [];
  readonly #unconfirmed = new Map<number, SentInput>();
  /** The end of the input sent so far: a marker can be split between two records. */
  #tail = "";
  #openPaste = false;
  /** Input was lost since the last paste ended. */
  #cut = false;
  /** The last epoch whose lost input was reported. */
  #lostEpoch: number | undefined;
  /** The end of the last output, for a mode change that is split between two records. */
  #outputTail = "";
  #replayed = false;

  constructor(options: {
    transmit: (action: TerminalAction) => void;
    lost: (openPaste: boolean) => void;
    /** The program asks for bracketed paste now. */
    programPastes: () => boolean;
  }) {
    this.#transmit = options.transmit;
    this.#lost = options.lost;
    this.#programPastes = options.programPastes;
  }

  send(actions: readonly TerminalAction[]): void {
    this.#waiting.push(...actions);
    this.#flush();
  }

  /** The computer answered one input record. */
  receipt(seq: number, reached: boolean): void {
    const input = this.#unconfirmed.get(seq);
    if (!input) return;
    this.#unconfirmed.delete(seq);
    if (reached) this.#reached(input);
    // One loss refuses many records; the later ones can come after the user types again.
    else if (input.epoch !== this.#lostEpoch) {
      this.#lostEpoch = input.epoch;
      this.#report();
    }
    this.#flush();
  }

  /** Control changed: the computer refuses input of every epoch but `epoch`, so it is not sent. */
  control(epoch: number | undefined): void {
    const kept = this.#waiting.filter((action) => !("epoch" in action) || action.epoch === epoch);
    const lost = this.#waiting.find((action) => action.kind === "input" && !kept.includes(action));
    this.#waiting = kept;
    if (lost?.kind === "input" && lost.epoch !== this.#lostEpoch) {
      this.#lostEpoch = lost.epoch;
      this.#report();
    }
    this.#flush();
  }

  /** The mount or its stream ended. What was not confirmed may or may not have arrived. */
  reset(): void {
    const unknown = [...this.#unconfirmed.values()];
    const lost = unknown.length > 0 || this.#waiting.some(({ kind }) => kind === "input");
    this.#unconfirmed.clear();
    this.#waiting = [];
    this.#lostEpoch = undefined;
    if (unknown.some(({ opensPaste }) => opensPaste)) this.#openPaste = true;
    if (lost) this.#report();
  }

  /** A program that sets its paste mode again is no longer inside the paste that was cut off. */
  output(data: Uint8Array): void {
    if (!this.#cut || !this.#openPaste || this.#replayed) return;
    const output = this.#outputTail + latin1.decode(data);
    if (output.includes(PASTE_MODE)) this.#openPaste = false;
    this.#outputTail = output.slice(1 - PASTE_MODE.length);
  }

  /** The output that follows starts from the beginning, with every old change of the paste mode. */
  outputReplayed(): void {
    this.#replayed = true;
  }

  #report(): void {
    if (!this.#cut) {
      this.#outputTail = "";
      this.#replayed = false;
    }
    this.#cut = true;
    this.#lost(this.#openPaste);
  }

  #reached({ epoch, opensPaste, closesPaste }: SentInput): void {
    if (epoch === this.#lostEpoch) this.#lostEpoch = undefined;
    if (opensPaste) this.#openPaste = true;
    if (closesPaste) {
      this.#openPaste = false;
      this.#cut = false;
    } else if (opensPaste && this.#cut) this.#report();
  }

  #flush(): void {
    let done = 0;
    for (const action of this.#waiting) {
      if (action.kind === "input" && !this.#needless(action)) {
        if (this.#unconfirmed.size >= UNCONFIRMED_INPUTS) break;
        this.#track(action);
        this.#transmit(action);
      } else if (action.kind !== "input") this.#transmit(action);
      done += 1;
    }
    this.#waiting.splice(0, done);
  }

  /** Ends a paste that the program has left already; it would show the marker as text. */
  #needless({ data }: Input): boolean {
    if (!this.#cut || text(data) !== PASTE_END) return false;
    return !this.#openPaste || !this.#programPastes();
  }

  #track({ epoch, seq, data }: Input): void {
    const start = text(data.subarray(0, PASTE_START.length));
    const end = this.#tail + text(data.subarray(-PASTE_END.length));
    this.#tail = end.slice(-PASTE_END.length);
    this.#unconfirmed.set(seq, {
      epoch,
      opensPaste: start === PASTE_START,
      closesPaste: end.endsWith(PASTE_END),
    });
  }
}

function text(bytes: Uint8Array): string {
  return bytes.length > PASTE_START.length ? "" : String.fromCharCode(...bytes);
}
