import type { InboxCursor, InboxEvent, TerminalInbox } from "./inbox.ts";

/** Last complete Inbox update for one environment and one client subscription. */
export class InboxResume {
  #checkpoint: { cursor: InboxCursor; inbox: TerminalInbox } | undefined;

  get cursor(): InboxCursor | undefined {
    return this.#checkpoint?.cursor;
  }

  get snapshot(): TerminalInbox | undefined {
    return this.#checkpoint?.inbox;
  }

  observe(event: InboxEvent, inbox: TerminalInbox): void {
    if (event.cursor) this.#checkpoint = { cursor: event.cursor, inbox };
    else if (event.kind === "snapshot") this.#checkpoint = undefined;
  }
}
