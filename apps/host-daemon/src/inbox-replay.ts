import { randomUUID } from "node:crypto";

import type { InboxCursor, TerminalInbox } from "@sigo/terminals/contract";

const CHECKPOINT_BYTES = 2 * 1024 * 1024;
const CHECKPOINT_COUNT = 64;

interface Checkpoint {
  readonly cursor: InboxCursor;
  readonly inbox: TerminalInbox;
  readonly bytes: number;
  readonly fingerprint: string;
}

/** Checkpoints are shared by subscribers to one authorized Inbox projection. */
export class InboxReplay {
  readonly #id = randomUUID();
  readonly #checkpoints: Checkpoint[] = [];
  #bytes = 0;
  #seq = 0;

  find(cursor: InboxCursor | undefined): TerminalInbox | undefined {
    if (cursor?.id !== this.#id) return undefined;
    return this.#checkpoints.find((entry) => entry.cursor.seq === cursor.seq)?.inbox;
  }

  checkpoint(inbox: TerminalInbox): InboxCursor {
    const fingerprint = JSON.stringify(inbox);
    const last = this.#checkpoints.at(-1);
    if (last?.cursor.seq === this.#seq && last.fingerprint === fingerprint) return last.cursor;
    const bytes = Buffer.byteLength(fingerprint);
    const cursor = { id: this.#id, seq: ++this.#seq };
    if (bytes > CHECKPOINT_BYTES) return cursor;
    this.#checkpoints.push({ cursor, inbox, bytes, fingerprint });
    this.#bytes += bytes;
    while (this.#bytes > CHECKPOINT_BYTES || this.#checkpoints.length > CHECKPOINT_COUNT) {
      this.#bytes -= this.#checkpoints.shift()?.bytes ?? 0;
    }
    return cursor;
  }
}
