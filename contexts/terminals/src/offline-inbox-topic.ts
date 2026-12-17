import type { TopicCursor } from "@sigo/relay/contract";

import type { ProtoInboxDisplayEvent } from "./client/proto-inbox-topics.ts";
import { cachedInboxSnapshotSchema, type OfflineInboxSnapshot } from "./offline-inbox.ts";

interface InboxDisplayCache {
  read(): Promise<{ value: unknown; cursor?: TopicCursor | undefined } | undefined>;
  save(value: OfflineInboxSnapshot, cursor: TopicCursor): void;
}

/** Follow the bounded display stream without installing its state in the interactive Inbox reducer. */
export async function followOfflineInbox(
  cache: InboxDisplayCache,
  open: (cursor: TopicCursor | undefined) => AsyncIterable<ProtoInboxDisplayEvent>,
  signal: AbortSignal,
): Promise<void> {
  const cached = await cache.read();
  if (signal.aborted) return;
  const display = cachedInboxSnapshotSchema.safeParse(cached?.value);
  let value = cached?.cursor && display.success ? display.data : undefined;
  for await (const event of open(value && cached?.cursor)) {
    if (signal.aborted) return;
    if (event.kind === "snapshot") value = event.value;
    if (value) cache.save(value, event.cursor);
  }
}
