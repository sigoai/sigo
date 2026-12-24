import type { InputRules } from "@sigo/terminal-engine/bindings";

import type { KeyTrace } from "./key-trace.ts";
import { typedBytes, type TypedInput } from "./terminal-input.ts";
import type { TerminalWorkerCommand, TerminalWorkerEvent } from "./terminal-port.ts";

type Answer = Extract<TerminalWorkerEvent, { kind: "typed" }>;

interface Options {
  readonly rules: Pick<InputRules, "encodeTextPaste" | "lineEditBytes">;
  readonly trace: Pick<KeyTrace, "command">;
  readonly ask: (command: TerminalWorkerCommand) => void;
  readonly typed: (bytes: Uint8Array) => void;
}

/**
 * Turns input into bytes, in the order it was typed. A key or a paste needs the program's modes,
 * which the Worker has. Text needs nothing from it and does not wait, unless something typed before
 * it does: Chromium holds the Worker's answer to a key until the next frame.
 */
export class TypingOrder {
  readonly #options: Options;
  /** Input that the Worker has not answered yet. */
  #asked = 0;

  constructor(options: Options) {
    this.#options = options;
  }

  enter(input: TypedInput): void {
    const { trace, ask, typed } = this.#options;
    const command = { kind: "type", input } as const;
    if (input.kind === "text" && this.#asked === 0) {
      trace.command(command);
      return typed(new TextEncoder().encode(input.text));
    }
    this.#asked += 1;
    ask(command);
  }

  answered(answer: Answer): void {
    this.#asked -= 1;
    this.#options.typed(typedBytes(this.#options.rules, answer));
  }
}
