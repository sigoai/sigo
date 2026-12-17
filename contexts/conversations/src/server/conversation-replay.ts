import { createHash, randomUUID } from "node:crypto";

import type { TopicCursor } from "@sigo/relay/contract";
import type { TerminalReference } from "@sigo/terminals/contract";

import type { ConversationEntry } from "../contract.ts";

const MAX_STREAMS = 128;
const MAX_CHECKPOINTS = 64;
const RETENTION_MS = 30_000;

function anchor(entry: ConversationEntry | undefined): string | undefined {
  return entry && createHash("sha256").update(JSON.stringify(entry)).digest("hex");
}

interface Checkpoint {
  readonly at: number;
  readonly anchor: string | undefined;
}

interface Replay {
  readonly scope: string;
  readonly checkpoints: Map<number, Checkpoint>;
  writer: symbol;
  seq: number;
}

/** Bounded transcript anchors enable catch-up without retaining transcript bodies or commands. */
export class ConversationReplays {
  readonly #streams = new Map<string, Replay>();

  open(
    access: string,
    reference: TerminalReference,
    conversationId: string,
    entries: readonly ConversationEntry[],
    more: boolean,
    requested: TopicCursor | undefined,
  ): {
    readonly entries: readonly ConversationEntry[];
    readonly cursor: TopicCursor;
    readonly from?: TopicCursor;
    advance(
      entries: readonly ConversationEntry[],
    ): { from: TopicCursor; cursor: TopicCursor } | undefined;
  } {
    const scope = JSON.stringify([
      access,
      reference.environmentId,
      reference.coreId,
      reference.terminalId,
      conversationId,
    ]);
    const previous = requested && this.#streams.get(requested.generation);
    const base = requested && previous?.scope === scope && previous.checkpoints.get(requested.seq);
    const index =
      base && base.at + RETENTION_MS >= Date.now()
        ? base.anchor === undefined
          ? more
            ? -2
            : -1
          : entries.findIndex((entry) => anchor(entry) === base.anchor)
        : -2;
    const canResume =
      !!requested && !!base && (index >= 0 || (index === -1 && base.anchor === undefined));
    const writer = Symbol();
    const generation = canResume ? requested.generation : randomUUID();
    const replay: Replay =
      canResume && previous ? previous : { scope, writer, seq: 0, checkpoints: new Map() };
    replay.writer = writer;
    this.#streams.delete(generation);
    this.#streams.set(generation, replay);
    if (this.#streams.size > MAX_STREAMS) this.#streams.delete(this.#streams.keys().next().value!);

    const checkpoint = (entry: ConversationEntry | undefined) => {
      const cursor = { generation, seq: ++replay.seq };
      replay.checkpoints.set(cursor.seq, { at: Date.now(), anchor: anchor(entry) });
      if (replay.checkpoints.size > MAX_CHECKPOINTS)
        replay.checkpoints.delete(replay.checkpoints.keys().next().value!);
      return cursor;
    };
    const cursor =
      canResume && index === entries.length - 1 && replay.seq === requested.seq
        ? requested
        : checkpoint(entries.at(-1));
    let current = cursor;
    return {
      entries: canResume ? entries.slice(index + 1) : entries,
      cursor,
      ...(canResume && { from: requested }),
      advance(changes) {
        if (replay.writer !== writer || !changes.length) return undefined;
        const from = current;
        current = checkpoint(changes.at(-1));
        return { from, cursor: current };
      },
    };
  }
}
