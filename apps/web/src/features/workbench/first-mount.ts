import type { TerminalMachine } from "@sigo/terminal-engine/bindings";

import type { TerminalGrid } from "./terminal-surface.ts";

type Mount = (machine: TerminalMachine, grid: TerminalGrid, typed: Uint8Array) => void;

/** A grid as the control machine takes it. */
export function measures({ cols, rows, cellWidth, cellHeight }: TerminalGrid) {
  return [cols, rows, cellWidth, cellHeight] as const;
}

/**
 * The first mount of a terminal waits for a stream and for the size of the pane (ADR-0095); a pane
 * that is not laid out has none. What is typed meanwhile, which the control machine would drop, goes
 * on in one piece, because the machine keeps only so many while it waits for control.
 */
export class FirstMount {
  readonly #mount: Mount;
  readonly #typed: Uint8Array[] = [];
  #sent = false;
  /** The machine, while there is a stream to mount on. */
  #machine: TerminalMachine | undefined;
  #grid: TerminalGrid | undefined;

  constructor(mount: Mount) {
    this.#mount = mount;
  }

  /** The mount was sent. Everything after it goes to the machine. */
  get sent(): boolean {
    return this.#sent;
  }

  measured(grid: TerminalGrid): void {
    this.#grid = grid;
    this.#send();
  }

  /** The stream can carry a mount. */
  ready(machine: TerminalMachine): void {
    this.#machine = machine;
    this.#send();
  }

  type(bytes: Uint8Array): void {
    this.#typed.push(bytes);
  }

  /** Forgets what was typed, and tells whether there was any. */
  streamLost(): boolean {
    this.#machine = undefined;
    return this.#takeTyped().byteLength > 0;
  }

  #send(): void {
    if (this.#sent || !this.#machine || !this.#grid) return;
    this.#sent = true;
    this.#mount(this.#machine, this.#grid, this.#takeTyped());
  }

  #takeTyped(): Uint8Array {
    const all = new Uint8Array(this.#typed.reduce((size, bytes) => size + bytes.byteLength, 0));
    let end = 0;
    for (const bytes of this.#typed.splice(0)) {
      all.set(bytes, end);
      end += bytes.byteLength;
    }
    return all;
  }
}
