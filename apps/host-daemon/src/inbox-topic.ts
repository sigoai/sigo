import type { InboxSource } from "@sigo/notifications/server";
import { diffTopicValue, type TopicCursor } from "@sigo/relay/contract";
import {
  diffInbox,
  offlineInboxValue,
  type OfflineInboxSnapshot,
  type InboxSubscriptionFrame,
  type TerminalInbox,
} from "@sigo/terminals/contract";

import { InboxReplay } from "./inbox-replay.ts";
import { readOnChange, streamTopic, TopicReplay } from "./topic-replay.ts";
import type { WorkbenchAccess } from "./workbench.ts";

const histories = new WeakMap<InboxSource, InboxReplay>();
const MAX_PUBLICATION_BYTES = 4 * 1024 * 1024;
const MAX_BACKLOG_BYTES = MAX_PUBLICATION_BYTES + 4096;
const encoder = new TextEncoder();
const noop = () => {};

function checkpoint(history: InboxReplay, inbox: TerminalInbox): TopicCursor {
  const { id, seq } = history.checkpoint(inbox);
  return { generation: id, seq };
}

interface Published {
  readonly inbox: TerminalInbox;
  readonly cursor: TopicCursor;
}

function transition(
  before: Published | undefined,
  next: Published,
): InboxSubscriptionFrame | undefined {
  const { cursor, inbox } = next;
  if (before) {
    if (before.cursor.seq === cursor.seq) return;
    const changes = diffInbox(before.inbox, inbox);
    if (changes.length && changes.every((change) => change.kind !== "snapshot")) {
      return { kind: "changes", from: before.cursor, cursor, changes };
    }
  }
  return { kind: "snapshot", cursor, inbox };
}

class TopicBacklogExceeded extends Error {}

/** Capture the projection and emit its fixed catch-up boundary before releasing newer publications. */
export function streamInboxTopic(
  source: InboxSource,
  access: Pick<WorkbenchAccess, "active" | "watch">,
  cursor?: TopicCursor,
): Response {
  if (!source.current()) return Response.json({ error: "core_unavailable" }, { status: 503 });
  const history = histories.get(source) ?? new InboxReplay();
  histories.set(source, history);
  const lifetime = new AbortController();
  const signal = lifetime.signal;
  let release = noop;
  const body = new ReadableStream<Uint8Array>(
    {
      start(sink) {
        let previous: Published | undefined;
        function write(frame: InboxSubscriptionFrame | undefined) {
          if (!frame || signal.aborted) return;
          const bytes = encoder.encode(JSON.stringify(frame) + "\n");
          if (bytes.length > MAX_PUBLICATION_BYTES || bytes.length > (sink.desiredSize ?? 0)) {
            return lifetime.abort(new TopicBacklogExceeded());
          }
          sink.enqueue(bytes);
        }
        function publish() {
          if (signal.aborted) return;
          const inbox = source.current()?.inbox;
          if (!inbox || !access.active()) {
            lifetime.abort();
            return;
          }
          const saved =
            !previous && cursor && history.find({ id: cursor.generation, seq: cursor.seq });
          const next = { inbox, cursor: checkpoint(history, inbox) };
          const before = previous ?? (saved && cursor ? { inbox: saved, cursor } : undefined);
          write(transition(before, next));
          if (!previous) write({ kind: "caught-up", cursor: next.cursor });
          previous = next;
        }

        // A synchronous notification during registration is covered by the first capture.
        let ready = false;
        const unsubscribe = source.subscribe(() => {
          if (ready) publish();
        });
        const unwatch = access.watch(lifetime);
        release = () => {
          unsubscribe();
          unwatch();
          signal.removeEventListener("abort", finish);
        };
        function finish() {
          release();
          if (signal.reason instanceof TopicBacklogExceeded) sink.error(signal.reason);
          else sink.close();
        }
        if (signal.aborted) return finish();
        signal.addEventListener("abort", finish, { once: true });
        ready = true;
        publish();
      },
      cancel() {
        release();
        lifetime.abort();
      },
    },
    new ByteLengthQueuingStrategy({ highWaterMark: MAX_BACKLOG_BYTES }),
  );
  return new Response(body, { headers: { "content-type": "application/x-ndjson" } });
}

const displayHistories = new WeakMap<InboxSource, TopicReplay<OfflineInboxSnapshot>>();

export function streamInboxDisplayTopic(
  source: InboxSource,
  access: Pick<WorkbenchAccess, "active" | "watch">,
  cursor?: TopicCursor,
): Response {
  if (!source.current()) return Response.json({ error: "core_unavailable" }, { status: 503 });
  const replay = displayHistories.get(source) ?? new TopicReplay<OfflineInboxSnapshot>();
  displayHistories.set(source, replay);
  return streamTopic({
    source: {
      open(signal) {
        return readOnChange(
          signal,
          async () => {
            const current = source.current();
            if (!current) throw new Error("Inbox display is temporarily unavailable.");
            return offlineInboxValue(current.inbox);
          },
          (notify) => source.subscribe(notify),
        );
      },
    },
    access,
    replay,
    cursor,
    snapshot: (value) => ({ value }),
    diff: diffTopicValue,
  });
}
