import { setTimeout as delay } from "node:timers/promises";

import type { CoreSession } from "@sigo/environment/server";
import type { VersionedLayout } from "@sigo/layout/contract";
import { diffTopicValue, type TopicCursor } from "@sigo/relay/contract";

import type { LayoutSubscription, LayoutWatchHub } from "./layout-watch.ts";
import { readOnChange, streamTopic, TopicReplays } from "./topic-replay.ts";
import type { WorkbenchAccess, WorkbenchOptions } from "./workbench.ts";

type Layouts = Record<string, VersionedLayout>;
const layoutTopics = new WeakMap<LayoutWatchHub, TopicReplays<Layouts>>();

interface LayoutTopicOptions {
  readonly hub: LayoutWatchHub;
  readonly findCore: WorkbenchOptions["coreSessions"]["find"];
  readonly requested: readonly string[];
  readonly cursor?: TopicCursor | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly access: WorkbenchAccess;
  project(
    core: CoreSession,
    layout: VersionedLayout,
    signal: AbortSignal,
  ): Promise<VersionedLayout>;
  subscribe?(notify: () => void): () => void;
}

export function streamLayoutTopic(options: LayoutTopicOptions): Response {
  const ids = [...new Set(options.requested)].sort();
  const histories = layoutTopics.get(options.hub) ?? new TopicReplays<Layouts>();
  layoutTopics.set(options.hub, histories);
  const replay = histories.for(JSON.stringify(ids));
  if (!replay) return Response.json({ error: "layout_unavailable" }, { status: 503 });
  return streamTopic({
    source: {
      async *open(signal) {
        const snapshots = new Map<string, { core: CoreSession; layout: VersionedLayout }>();
        const active = new Set<LayoutSubscription>();

        async function attach(id: string) {
          let subscription: LayoutSubscription | undefined;
          try {
            const core = await options.findCore(id, signal);
            if (!core || signal.aborted) return undefined;
            subscription = await options.hub.subscribe(core, signal);
            const first = await subscription.snapshots.next();
            if (first.done || signal.aborted) {
              subscription.close();
              return undefined;
            }
            snapshots.set(id, { core, layout: first.value });
            active.add(subscription);
            return { core, subscription };
          } catch {
            subscription?.close();
            signal.throwIfAborted();
            return undefined;
          }
        }

        async function follow(
          id: string,
          attachment: Awaited<ReturnType<typeof attach>>,
          notify: () => void,
        ) {
          let backoff = 500;
          while (!signal.aborted) {
            if (attachment) {
              const { core, subscription } = attachment;
              try {
                for await (const layout of subscription.snapshots) {
                  snapshots.set(id, { core, layout });
                  notify();
                }
              } finally {
                active.delete(subscription);
                subscription.close();
                snapshots.delete(id);
                notify();
              }
              backoff = 500;
            }
            await delay(backoff, undefined, { signal });
            attachment = await attach(id);
            if (attachment) notify();
            else backoff = Math.min(5_000, backoff * 2);
          }
        }

        try {
          const opened = await Promise.all(ids.map(attach));
          yield* readOnChange(
            signal,
            async () => {
              const entries = await Promise.all(
                [...snapshots.values()].map(async ({ core, layout }) => {
                  try {
                    const activeCore = core.machine
                      ? await options.findCore(core.coreId, signal)
                      : core;
                    if (activeCore)
                      return [
                        core.coreId,
                        await options.project(activeCore, layout, signal),
                      ] as const;
                  } catch {
                    signal.throwIfAborted();
                  }
                  return [core.coreId, layout] as const;
                }),
              );
              return Object.fromEntries(entries);
            },
            (notify) => {
              const unsubscribe = options.subscribe?.(notify);
              let remoteTick: ReturnType<typeof setInterval> | undefined;
              function refresh() {
                const hasMachine = [...snapshots.values()].some(({ core }) => core.machine);
                if (options.subscribe && hasMachine && !remoteTick)
                  remoteTick = setInterval(notify, 5_000);
                else if (!hasMachine && remoteTick) {
                  clearInterval(remoteTick);
                  remoteTick = undefined;
                }
                notify();
              }
              refresh();
              ids.forEach(
                (id, index) => void follow(id, opened[index], refresh).catch(() => undefined),
              );
              return () => {
                clearInterval(remoteTick);
                unsubscribe?.();
              };
            },
          );
        } finally {
          for (const subscription of active) subscription.close();
        }
      },
    },
    replay,
    cursor: options.cursor,
    signal: options.signal,
    access: options.access,
    snapshot: (layouts) => ({ value: layouts }),
    diff: diffTopicValue,
  });
}
