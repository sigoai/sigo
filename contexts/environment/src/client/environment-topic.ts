import { EnvironmentStreamService } from "@sigo/daemon-protocol";
import {
  topicKey,
  TopicUnavailable,
  type ChannelTopic,
  type TopicPublication,
} from "@sigo/relay/channel-client";
import type { TopicCursor } from "@sigo/relay/contract";
import type { Session } from "@sigo/secure-channel";

import type { EnvironmentStreamEvent } from "../environment-stream-contract.ts";
import { ProtoCoreUnavailableError, streamProtoEnvironmentFrames } from "./proto-stream.ts";

export type EnvironmentSnapshotEvent = Extract<EnvironmentStreamEvent, { kind: "snapshot" }>;

function applyEnvironmentEvent(
  current: EnvironmentSnapshotEvent,
  event: EnvironmentStreamEvent,
): EnvironmentSnapshotEvent {
  if (event.kind === "snapshot") return event;
  if (event.kind === "status") {
    return {
      ...current,
      revision: event.revision,
      generation: event.generation,
      localCore: event.localCore,
      directory: {
        ...current.directory,
        freshness: event.freshness,
        coreStatus: event.localCore,
      },
      ...(event.machines !== undefined && { machines: event.machines }),
    };
  }
  if (event.kind === "delta") {
    let cores = current.directory.cores;
    if (event.removeCore) {
      cores = cores.filter((core) => core.coreId !== event.coreId);
    } else if (event.core) {
      const exists = cores.some((core) => core.coreId === event.coreId);
      cores = exists
        ? cores.map((core) => (core.coreId === event.coreId ? event.core! : core))
        : [...cores, event.core];
    } else if (event.upserts || event.removes) {
      const removed = new Set(event.removes ?? []);
      const upserted = new Map((event.upserts ?? []).map((t) => [t.terminalId, t]));
      cores = cores.map((core) => {
        if (core.coreId !== event.coreId) return core;
        const kept = core.terminals
          .filter((t) => !removed.has(t.terminalId))
          .map((t) => {
            const replacement = upserted.get(t.terminalId);
            if (replacement) {
              upserted.delete(t.terminalId);
              return replacement;
            }
            return t;
          });
        return {
          ...core,
          ...(event.freshness !== undefined && { freshness: event.freshness }),
          terminals: [...kept, ...upserted.values()],
        };
      });
    }
    return {
      ...current,
      revision: event.revision,
      generation: event.generation,
      directory: {
        ...current.directory,
        ...(event.freshness !== undefined && { freshness: event.freshness }),
        cores,
      },
    };
  }
  return current;
}

async function* openEnvironmentTopic(
  session: Session,
  resumeCursor: TopicCursor | undefined,
  signal: AbortSignal,
): AsyncGenerator<TopicPublication<EnvironmentSnapshotEvent>, void, undefined> {
  let lastCursor: TopicCursor | undefined = resumeCursor;
  let caughtUp = false;
  try {
    for await (const frame of streamProtoEnvironmentFrames(session, signal, resumeCursor)) {
      if (frame.kind === "caught-up") {
        lastCursor = frame.cursor;
        if (!caughtUp) {
          caughtUp = true;
          yield { kind: "caught-up", cursor: frame.cursor };
        }
        continue;
      }
      const event = frame.event;
      if (event.kind === "heartbeat") continue;
      if (event.kind === "snapshot") {
        const generation = event.incarnation ?? lastCursor?.generation ?? crypto.randomUUID();
        const cursor: TopicCursor = { generation, seq: Math.max(event.revision, 1) };
        lastCursor = cursor;
        yield { kind: "snapshot", cursor, apply: () => event };
        continue;
      }
      if (!lastCursor) continue;
      const from = lastCursor;
      const cursor: TopicCursor = {
        generation: from.generation,
        seq: Math.max(event.revision, from.seq + 1),
      };
      lastCursor = cursor;
      yield {
        kind: "changes",
        from,
        cursor,
        apply: (previous) => applyEnvironmentEvent(previous, event),
      };
    }
  } catch (error) {
    if (error instanceof ProtoCoreUnavailableError) {
      throw new TopicUnavailable();
    }
    throw error;
  }
}

/** The whole Environment projection, kept as one snapshot that deltas and status events update. */
export const environmentTopic: ChannelTopic<EnvironmentSnapshotEvent> = {
  key: topicKey(EnvironmentStreamService.method.streamEnvironment),
  name: "environment",
  open: openEnvironmentTopic,
};
