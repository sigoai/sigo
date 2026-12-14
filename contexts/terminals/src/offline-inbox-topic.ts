import { TopicReader } from "@sigo/relay/channel-client";
import { applyTopicPatch, type TopicCursor } from "@sigo/relay/contract";

import { cachedInboxSnapshotSchema, type OfflineInboxSnapshot } from "./offline-inbox.ts";

interface InboxDisplayCache {
  read(): Promise<{ value: unknown; cursor?: TopicCursor | undefined } | undefined>;
  save(value: OfflineInboxSnapshot, cursor: TopicCursor): void;
}

/** Follow the bounded display topic without installing its state in the interactive Inbox reducer. */
export async function followOfflineInbox(
  cache: InboxDisplayCache,
  open: (request: { subscription: true; cursor?: TopicCursor }) => AsyncIterable<Uint8Array>,
  signal: AbortSignal,
): Promise<void> {
  const cached = await cache.read();
  if (signal.aborted) return;
  const display = cachedInboxSnapshotSchema.safeParse(cached?.value);
  const seed =
    cached?.cursor && display.success ? { cursor: cached.cursor, value: display.data } : undefined;
  const reader = new TopicReader<OfflineInboxSnapshot>();
  for await (const value of reader.read(
    open,
    {
      snapshot: (frame) => cachedInboxSnapshotSchema.parse(frame.value),
      changes: (before, changes) =>
        cachedInboxSnapshotSchema.parse(applyTopicPatch(before, changes)),
    },
    signal,
    seed,
  )) {
    if (reader.cursor) cache.save(value, reader.cursor);
    if (signal.aborted) return;
  }
}
