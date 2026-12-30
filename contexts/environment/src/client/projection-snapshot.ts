import type { TopicCursor } from "@sigo/relay/contract";
import type { OfflineSnapshot } from "@sigo/state";

import { environmentStreamEventSchema } from "../environment-stream-contract.ts";
import type { ProjectionTransport } from "./projection-store-types.ts";

/** Share storage I/O across subscriptions, but let each reader check its own lifetime. */
export function createEnvironmentSnapshotLoader(
  read: () => Promise<OfflineSnapshot | undefined>,
  seed: (value: { cursor: TopicCursor; value: unknown }) => void,
): NonNullable<ProjectionTransport["loadSnapshot"]> {
  let pending: ReturnType<typeof read> | undefined;
  return async (signal) => {
    if (signal.aborted) return;
    pending ??= read().finally(() => {
      pending = undefined;
    });
    const cached = await pending;
    if (!cached || signal.aborted) return;
    const event = environmentStreamEventSchema.safeParse(cached.value);
    if (!event.success || event.data.kind !== "snapshot") return;
    if (cached.cursor) seed({ cursor: cached.cursor, value: cached.value });
    return {
      event: { ...event.data, ...(cached.cursor && { incarnation: cached.cursor.generation }) },
      savedAt: cached.savedAt,
    };
  };
}
