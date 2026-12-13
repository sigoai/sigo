import type { InboxSource } from "@sigo/notifications/server";
import { diffInbox, type InboxCursor } from "@sigo/terminals/contract";

import { InboxReplay } from "./inbox-replay.ts";
import type { WorkbenchAccess } from "./workbench-contract.ts";
import {
  backlog,
  ndjson,
  reject,
  STREAM_HEADERS,
  STREAM_HIGH_WATER_BYTES,
} from "./workbench-http.ts";

/** Close an Inbox stream if its backlog exceeds this byte limit; clients restart from a fresh snapshot on reconnect. */
/** Close an Inbox stream if its backlog exceeds this byte limit; clients restart from a fresh snapshot on reconnect. */
export const MAX_INBOX_BACKLOG_BYTES: number = 1024 * 1024;
const inboxReplays = new WeakMap<object, InboxReplay>();

/**
 * Inbox stream (NDJSON): emits the current snapshot first, then deltas as the projection changes. Ends when
 * all cores disconnect, core changes, session expires, window closes, or consumer backlogs; clients recover
 * from a fresh snapshot on resubscribe. Reused by the Desktop Local workbench when connecting directly to local core.
 */
export function streamInbox(
  agents: {
    current(): Pick<NonNullable<ReturnType<InboxSource["current"]>>, "inbox"> | undefined;
    subscribe: InboxSource["subscribe"];
  },
  access: Pick<WorkbenchAccess, "active" | "watch">,
  closed?: AbortSignal,
  resume?: { cursor?: InboxCursor | undefined },
): Response {
  const first = agents.current();
  if (!first) return reject(503, "core_unavailable");
  const replay = resume ? (inboxReplays.get(agents) ?? new InboxReplay()) : undefined;
  if (replay) inboxReplays.set(agents, replay);
  const checkpoint = replay?.find(resume?.cursor);
  const controller = new AbortController();
  const { signal } = controller;
  let open = true;
  let release: (() => void) | undefined;
  // Caller aborted the read (renderer abandoned fetch or client disconnected): end the stream and release subscriptions even if `cancel` never fired.
  const abort = () => controller.abort();
  const stream = new ReadableStream<Uint8Array>(
    {
      start(sink) {
        let previous = first.inbox;
        // On backlog overflow, `abort` synchronously closes the stream; drop subsequent writes instead of enqueueing into a closed stream.
        function write(event: object) {
          if (signal.aborted) return;
          sink.enqueue(ndjson(event));
          if (backlog(sink) > MAX_INBOX_BACKLOG_BYTES) controller.abort();
        }
        function writeChange(
          before: typeof previous | undefined,
          next: typeof previous,
          reconnect = false,
        ) {
          const cursor = replay?.checkpoint(next);
          if (!before) {
            write({ kind: "snapshot", inbox: next, ...(cursor && { cursor }) });
            return;
          }
          const changes = diffInbox(before, next);
          if (reconnect && cursor && !changes.length) write({ kind: "resumed", cursor });
          for (const [index, change] of changes.entries())
            write(index === changes.length - 1 && cursor ? { ...change, cursor } : change);
        }
        writeChange(checkpoint, previous, true);
        const unsubscribe = agents.subscribe(() => {
          if (signal.aborted) return;
          if (!access.active()) return controller.abort();
          const projected = agents.current();
          if (!projected) return controller.abort();
          writeChange(previous, projected.inbox);
          previous = projected.inbox;
        });
        const unwatch = access.watch(controller);
        closed?.addEventListener("abort", abort, { once: true });
        if (closed?.aborted) abort();
        release = () => {
          unsubscribe();
          unwatch();
          closed?.removeEventListener("abort", abort);
        };
        function finish() {
          if (!open) return;
          open = false;
          release?.();
          // Disconnect with an error if backlog remains above the high-water mark (equivalent to Node response needing drain); otherwise close normally.
          if (backlog(sink) >= STREAM_HIGH_WATER_BYTES)
            sink.error(new Error("inbox stream backlog"));
          else sink.close();
        }
        if (signal.aborted) finish();
        else signal.addEventListener("abort", finish, { once: true });
      },
      cancel() {
        if (!open) return;
        open = false;
        release?.();
        controller.abort();
      },
    },
    new ByteLengthQueuingStrategy({ highWaterMark: STREAM_HIGH_WATER_BYTES }),
  );
  return new Response(stream, { status: 200, headers: STREAM_HEADERS });
}
