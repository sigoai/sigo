import { randomUUID } from "node:crypto";

import type { CoreObservationRoute } from "@sigo/environment/server";
import type {
  TerminalGrid,
  TerminalReference,
  TerminalResumeCursor,
} from "@sigo/terminals/contract";
import type { TerminalControl, TerminalStreamEvent } from "@sigo/terminals/server";

const RETAIN_MS = 30_000;
const MAX_STREAMS = 128;
const MAX_BYTES = 256 * 1024;
const MAX_EVENTS = 1024;
const MAX_EVENT_BYTES = 64 * 1024;

interface ReplayAttachment extends TerminalResumeCursor {
  snapshot: boolean;
  route(): CoreObservationRoute | undefined;
  allowsInput(): boolean;
  events: AsyncGenerator<TerminalStreamEvent>;
  release(retain: boolean): void;
}

interface Entry {
  readonly offset: number;
  readonly grid: TerminalGrid | undefined;
  readonly event: TerminalStreamEvent;
}

function sameTerminal(a: TerminalReference, b: TerminalReference) {
  return a.environmentId === b.environmentId && a.coreId === b.coreId && a.address === b.address;
}

/** Each resumable mount owns a reader of the daemon's shared core stream. A detached reader keeps draining for a bounded grace period. */
export class TerminalReplay {
  readonly #streams = new Map<string, ReplayStream>();

  open(
    control: TerminalControl,
    reference: TerminalReference,
    scope: { output: string; input: string },
    history: number | undefined,
    cursor?: TerminalResumeCursor,
    initialGrid?: TerminalGrid,
  ): ReplayAttachment {
    const previous = cursor && this.#streams.get(cursor.id);
    if (cursor && previous?.canResume(scope.output, reference, cursor.offset))
      return previous.attach(cursor.offset, false, scope.input);
    if (
      previous?.detached &&
      previous.scope === scope.output &&
      sameTerminal(previous.reference, reference)
    )
      previous.close();
    if (this.#streams.size >= MAX_STREAMS) {
      for (const stream of this.#streams.values()) {
        if (stream.detached) {
          stream.close();
          break;
        }
      }
    }
    const stream = new ReplayStream(control, reference, scope.output, history, initialGrid, (id) =>
      this.#streams.delete(id),
    );
    // At capacity, live viewers can still mount. Their streams are closed immediately when disconnected.
    if (this.#streams.size < MAX_STREAMS) this.#streams.set(stream.id, stream);
    const opened = stream.attach(0, true, scope.input);
    return {
      ...opened,
      release: (retain: boolean) => opened.release(retain && this.#streams.has(stream.id)),
    };
  }

  closeAll(): void {
    for (const stream of this.#streams.values()) stream.close();
  }
}

class ReplayStream {
  readonly id = randomUUID();
  readonly reference: TerminalReference;
  readonly scope: string;
  readonly #drop: (id: string) => void;
  readonly #lifetime = new AbortController();
  readonly #events: Entry[] = [];
  #first = 0;
  #readAt: number | undefined;
  #offset = 0;
  #grid: TerminalGrid | undefined;
  #route: CoreObservationRoute | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #wakeReader: (() => void) | undefined;
  #wakeWriter: (() => void) | undefined;
  #done = false;
  #inputFence: { scope: string; holder: object | null } | undefined;
  readonly #control: TerminalControl;
  #error: unknown;

  constructor(
    control: TerminalControl,
    reference: TerminalReference,
    scope: string,
    history: number | undefined,
    initialGrid: TerminalGrid | undefined,
    drop: (id: string) => void,
  ) {
    this.#control = control;
    this.reference = reference;
    this.scope = scope;
    this.#drop = drop;
    const events = control.observe(
      reference,
      this.#lifetime.signal,
      (route) => {
        const previous = this.#route;
        this.#route = route;
        if (previous && (previous.pid !== route.pid || previous.createdMs !== route.createdMs)) {
          this.#error = new Error("Terminal instance replaced.");
          this.close();
        }
      },
      {
        ...(history !== undefined && { history }),
        ...(initialGrid && { initialGrid }),
      },
    );
    void this.#pump(events);
  }

  get detached() {
    return this.#readAt === undefined;
  }

  canResume(scope: string, reference: TerminalReference, offset: number) {
    return (
      this.detached &&
      !this.#done &&
      !!this.#route &&
      scope === this.scope &&
      sameTerminal(reference, this.reference) &&
      offset >= (this.#events[0]?.offset ?? this.#offset) &&
      offset <= this.#offset
    );
  }

  attach(offset: number, snapshot: boolean, inputScope: string): ReplayAttachment {
    clearTimeout(this.#timer);
    const index = snapshot
      ? 0
      : this.#events.findIndex(({ offset: start, event }) =>
          event.kind === "resize" ? start >= offset : start + event.data.byteLength > offset,
        );
    const entry = this.#events[index];
    this.#readAt = this.#first + (index < 0 ? this.#events.length : index);
    const attachment = new AbortController();
    return {
      id: this.id,
      offset,
      snapshot,
      route: () => this.#route,
      allowsInput: () =>
        !snapshot &&
        !this.#done &&
        this.#inputFence?.scope === inputScope &&
        this.#inputFence.holder === this.#control.handlerSince(this.reference, 0),
      events: this.#read(
        offset,
        snapshot ? undefined : (entry?.grid ?? this.#grid),
        attachment.signal,
      ),
      release: (retain: boolean) => {
        if (attachment.signal.aborted) return;
        attachment.abort();
        this.#readAt = undefined;
        this.#inputFence = {
          scope: inputScope,
          holder: this.#control.handlerSince(this.reference, 0),
        };
        this.#wakeReader?.();
        this.#wakeWriter?.();
        if (!retain || this.#done) this.close();
        else this.#timer = setTimeout(() => this.close(), RETAIN_MS).unref();
      },
    };
  }

  close() {
    clearTimeout(this.#timer);
    this.#lifetime.abort();
    this.#drop(this.id);
    this.#done = true;
    this.#wakeReader?.();
    this.#wakeWriter?.();
  }

  async #pump(events: AsyncGenerator<TerminalStreamEvent>) {
    try {
      for await (const event of events) {
        if (this.#lifetime.signal.aborted) break;
        if (event.kind === "resize") await this.#append(event);
        else
          for (
            let from = 0;
            from < event.data.length && !this.#lifetime.signal.aborted;
            from += MAX_EVENT_BYTES
          )
            await this.#append({
              kind: "data",
              data: new Uint8Array(event.data.subarray(from, from + MAX_EVENT_BYTES)),
            });
      }
    } catch (error) {
      this.#error = error;
    } finally {
      this.close();
    }
  }

  async #append(event: TerminalStreamEvent) {
    const size = event.kind === "data" ? event.data.byteLength : 0;
    for (;;) {
      const oldest = this.#events[0];
      if (
        !oldest ||
        (this.#events.length < MAX_EVENTS && this.#offset + size - oldest.offset <= MAX_BYTES)
      )
        break;
      // An attached consumer holds backpressure. A detached stream keeps collecting the most recent output.
      if (this.#readAt === this.#first) {
        await new Promise<void>((wake) => (this.#wakeWriter = wake));
        this.#wakeWriter = undefined;
        if (this.#lifetime.signal.aborted) return;
      } else {
        this.#events.shift();
        this.#first += 1;
      }
    }
    this.#events.push({ offset: this.#offset, grid: this.#grid, event });
    this.#offset += size;
    if (event.kind === "resize") this.#grid = { cols: event.cols, rows: event.rows };
    this.#wakeReader?.();
  }

  async *#read(
    offset: number,
    grid: TerminalGrid | undefined,
    signal: AbortSignal,
  ): AsyncGenerator<TerminalStreamEvent> {
    if (grid) yield { kind: "resize", ...grid };
    while (!signal.aborted && this.#readAt !== undefined) {
      const entry = this.#events[this.#readAt - this.#first];
      if (!entry) {
        if (this.#done) {
          if (this.#error) throw this.#error;
          return;
        }
        await new Promise<void>((wake) => {
          this.#wakeReader = () => {
            this.#wakeReader = undefined;
            wake();
          };
        });
        continue;
      }
      this.#readAt += 1;
      this.#wakeWriter?.();
      const { event } = entry;
      if (event.kind === "data" && offset > entry.offset)
        yield { kind: "data", data: event.data.subarray(offset - entry.offset) };
      else yield event;
    }
  }
}
