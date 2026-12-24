import type { TerminalWorkerCommand, TerminalWorkerEvent } from "./terminal-port.ts";
import type { FoundMatches } from "./terminal-search.ts";
import type { LineSource, PackedLines } from "./terminal-selection.ts";

/** What the page asks its terminal Worker to read. Each answer names its question. */
export type ReadCommand = Extract<TerminalWorkerCommand, { kind: "lines" | "search" }>;
export type ReadAnswer = Extract<TerminalWorkerEvent, { kind: "lines" | "matches" }>;

/** Asks the Worker for lines and matches, which only it has. */
export class TerminalReads implements LineSource {
  readonly #post: (command: ReadCommand) => void;
  readonly #limit: number;
  readonly #lines = new Map<number, (lines: PackedLines) => void>();
  readonly #matches = new Map<number, (found: FoundMatches) => void>();
  #last = 0;

  /** `limit` is the most matches one search loads. */
  constructor(post: (command: ReadCommand) => void, limit: number) {
    this.#post = post;
    this.#limit = limit;
  }

  readonly lines = (first: number, last: number, whole = false): Promise<PackedLines> => {
    const id = this.#nextId();
    return new Promise((resolve) => {
      this.#lines.set(id, resolve);
      this.#post({ kind: "lines", id, first, last, whole });
    });
  };

  readonly search = (query: string, caseSensitive: boolean): Promise<FoundMatches> => {
    const id = this.#nextId();
    return new Promise((resolve) => {
      this.#matches.set(id, resolve);
      this.#post({ kind: "search", id, query, caseSensitive, limit: this.#limit });
    });
  };

  answered(answer: ReadAnswer): void {
    if (answer.kind === "lines") {
      this.#lines.get(answer.id)?.(answer.lines);
      this.#lines.delete(answer.id);
    } else {
      this.#matches.get(answer.id)?.(answer.found);
      this.#matches.delete(answer.id);
    }
  }

  #nextId(): number {
    this.#last += 1;
    return this.#last;
  }
}
