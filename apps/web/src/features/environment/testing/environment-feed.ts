// Environment subscriptions for tests: publishes whole snapshots to the page like the channel worker does.
import type { EnvironmentSnapshotEvent } from "@sigo/environment/client";
import type { EnvironmentStreamEvent } from "@sigo/environment/contract";
import type { TopicState } from "@sigo/relay/channel-client";

import type { EnvironmentClient } from "../environment-api.ts";

function apply(
  current: EnvironmentSnapshotEvent,
  event: EnvironmentStreamEvent,
): EnvironmentSnapshotEvent {
  if (event.kind === "snapshot") return event;
  if (event.kind === "status")
    return {
      ...current,
      revision: event.revision,
      localCore: event.localCore,
      directory: {
        ...current.directory,
        freshness: event.freshness,
        coreStatus: event.localCore,
      },
    };
  if (event.kind !== "delta") return current;
  const upserts = event.upserts ?? [];
  return {
    ...current,
    revision: event.revision,
    directory: {
      ...current.directory,
      cores: current.directory.cores.map((core) =>
        core.coreId === event.coreId
          ? {
              ...core,
              terminals: [
                ...core.terminals.map(
                  (terminal) =>
                    upserts.find(({ terminalId: address }) => address === terminal.terminalId) ??
                    terminal,
                ),
                ...upserts.filter(
                  ({ terminalId: address }) =>
                    !core.terminals.some((terminal) => terminal.terminalId === address),
                ),
              ],
            }
          : core,
      ),
    },
  };
}

interface EnvironmentFeedStream {
  /** Publish the snapshot that results from this event. */
  push(event: EnvironmentStreamEvent): void;
  /** Lose the channel under the subscription. */
  close(): void;
}

/**
 * `open` runs for every subscription: it may reject, or return "unavailable" when the daemon has no
 * core. Accepted subscriptions are listed in `streams`.
 */
export function environmentFeed(
  open: (signal: AbortSignal) => Promise<"unavailable" | void> | "unavailable" | void = () => {},
) {
  const streams: EnvironmentFeedStream[] = [];
  const targets: unknown[] = [];
  const topic: EnvironmentClient["topic"] = async function* (target, signal) {
    targets.push(target);
    if ((await open(signal)) === "unavailable") {
      yield { live: false, unavailable: true };
      return;
    }
    const generation = crypto.randomUUID();
    const states: TopicState<unknown>[] = [];
    let current: EnvironmentSnapshotEvent | undefined;
    let seq = 0;
    let wake = () => {};
    streams.push({
      push(event) {
        if (current) current = apply(current, event);
        else if (event.kind === "snapshot") current = event;
        states.push({ live: true, cursor: { generation, seq: ++seq }, value: current });
        wake();
      },
      close() {
        states.push({ live: false });
        wake();
      },
    });
    signal.addEventListener("abort", () => wake(), { once: true });
    while (!signal.aborted) {
      const state = states.shift();
      if (state) yield state;
      else await new Promise<void>((resolve) => (wake = resolve));
    }
  };
  return { topic, streams, targets };
}
