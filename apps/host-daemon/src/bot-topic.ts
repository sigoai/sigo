import { createHash, randomUUID } from "node:crypto";

import { BOT_CONVERSATION_PROTOCOL_VERSION, type BotStreamEvent } from "@sigo/bots/contract";
import type { BotService } from "@sigo/bots/server";
import type { TopicCursor } from "@sigo/relay/contract";

import type { ApiRequest } from "./http-io.ts";
import { onApiClose } from "./http-io.ts";
import { readOnChange } from "./topic-replay.ts";
import type { WorkbenchAccess } from "./workbench.ts";

const MAX_EVENTS = 128;
const MAX_EVENT_BYTES = 448 * 1024;
const MAX_FRAME_BYTES = 512 * 1024;
const encode = new TextEncoder();

interface Entry {
  readonly seq: number;
  readonly event: BotStreamEvent;
  readonly bytes: number;
}

class BotHistory {
  readonly #incarnation = randomUUID();
  readonly #entries: Entry[] = [];
  readonly #listeners = new Set<() => void>();
  #seq = 1;
  #bytes = 0;

  constructor(bots: BotService) {
    bots.subscribe((event) => {
      const bytes = Buffer.byteLength(JSON.stringify(event));
      const seq = ++this.#seq;
      if (bytes > MAX_EVENT_BYTES) {
        this.#entries.length = 0;
        this.#bytes = 0;
      } else {
        this.#entries.push({ seq, event, bytes });
        this.#bytes += bytes;
        while (this.#bytes > MAX_EVENT_BYTES || this.#entries.length > MAX_EVENTS)
          this.#bytes -= this.#entries.shift()!.bytes;
      }
      for (const notify of this.#listeners) notify();
    });
  }

  subscribe(notify: () => void): () => void {
    this.#listeners.add(notify);
    return () => {
      this.#listeners.delete(notify);
    };
  }

  capture(botId: string | undefined, from: TopicCursor | undefined) {
    const digest = createHash("sha256")
      .update(JSON.stringify([this.#incarnation, botId]))
      .digest("hex");
    const generation = [
      digest.slice(0, 8),
      digest.slice(8, 12),
      digest.slice(12, 16),
      digest.slice(16, 20),
      digest.slice(20, 32),
    ].join("-");
    const cursor = { generation, seq: this.#seq };
    const oldest = this.#entries[0]?.seq ?? this.#seq + 1;
    if (from?.generation !== generation || from.seq > cursor.seq || from.seq < oldest - 1)
      return { cursor };
    const changes = this.#entries
      .filter(
        ({ seq, event }) =>
          seq > from.seq && (!botId || !("botId" in event) || botId === event.botId),
      )
      .map(({ event }) => event);
    return { cursor, changes };
  }
}

const histories = new WeakMap<BotService, BotHistory>();

export function streamBotTopic(
  request: ApiRequest,
  bots: BotService,
  botId: string | undefined,
  access: Pick<WorkbenchAccess, "active" | "watch">,
  initial: TopicCursor | undefined,
): Response {
  const history = histories.get(bots) ?? new BotHistory(bots);
  histories.set(bots, history);
  const lifetime = new AbortController();
  const signal = lifetime.signal;
  const unwatchRequest = onApiClose(request, () => lifetime.abort());
  const unwatch = access.watch(lifetime);
  let from = initial;
  const publications = readOnChange(
    signal,
    async () => {
      const cut = history.capture(botId, from);
      if (cut.changes) return cut;
      const conversation = botId ? bots.getBot(botId) : undefined;
      return {
        ...cut,
        snapshot: {
          kind: "snapshot",
          protocolVersion: BOT_CONVERSATION_PROTOCOL_VERSION,
          revision: bots.getRevision(),
          environmentId: bots.environmentId,
          bots: bots.listBots(),
          ...(conversation && { conversation }),
        },
      };
    },
    (notify) => history.subscribe(notify),
  );
  let first = true;
  let closed = false;
  function release() {
    if (closed) return;
    closed = true;
    lifetime.abort();
    unwatchRequest();
    unwatch();
    signal.removeEventListener("abort", abort);
    void publications.return(undefined).catch(() => undefined);
  }
  let controller: ReadableStreamDefaultController<Uint8Array>;
  function abort() {
    if (closed) return;
    release();
    controller.close();
  }
  const stream = new ReadableStream<Uint8Array>({
    start(sink) {
      controller = sink;
      if (signal.aborted) abort();
      else signal.addEventListener("abort", abort, { once: true });
    },
    async pull(sink) {
      try {
        const item = await publications.next();
        if (closed) return;
        if (item.done || !access.active()) return abort();
        const { cursor, changes } = item.value;
        function send(frame: object) {
          const bytes = encode.encode(JSON.stringify(frame) + "\n");
          if (bytes.length > MAX_FRAME_BYTES)
            throw new Error("Bot topic publication exceeds the frame limit.");
          sink.enqueue(bytes);
        }
        if ("snapshot" in item.value)
          send({ kind: "snapshot", cursor, value: item.value.snapshot });
        else if (from && cursor.seq !== from.seq) send({ kind: "changes", from, cursor, changes });
        if (first) send({ kind: "caught-up", cursor });
        first = false;
        from = cursor;
      } catch (error) {
        if (closed) return;
        release();
        sink.error(error);
      }
    },
    cancel: release,
  });
  return new Response(stream, {
    headers: { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store" },
  });
}
