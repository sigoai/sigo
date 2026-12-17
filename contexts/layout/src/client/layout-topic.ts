import {
  CORE_UNAVAILABLE_DOMAIN_CODE,
  createDaemonRpcClient,
  isDaemonRpcError,
  LAYOUT_UNAVAILABLE_DOMAIN_CODE,
  LayoutService,
  StatusCode,
} from "@sigo/daemon-protocol";
import {
  topicKey,
  TopicUnavailable,
  type ChannelTopic,
  type TopicPublication,
} from "@sigo/relay/channel-client";
import { applyTopicPatch, type TopicCursor } from "@sigo/relay/contract";
import type { Session } from "@sigo/secure-channel";

import { decodeLayoutView } from "./layout-rpc.ts";
import { parseLayoutView, type LayoutView } from "./layout-view.ts";

/** Layouts by core id. */
export type LayoutViews = Record<string, LayoutView>;

function readCursor(
  cursor: { readonly generation: string; readonly seq: number } | undefined,
): TopicCursor | undefined {
  return cursor && cursor.generation && cursor.seq > 0
    ? { generation: cursor.generation, seq: cursor.seq }
    : undefined;
}

async function* openLayouts(
  session: Session,
  coreIds: readonly string[],
  resumeCursor: TopicCursor | undefined,
  signal: AbortSignal,
): AsyncGenerator<TopicPublication<LayoutViews>, void, undefined> {
  const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
  let last = resumeCursor;
  let caughtUp = false;
  // The first frames carry one core each; they are published together once the daemon has caught up.
  let initial: LayoutViews | undefined;
  try {
    for await (const frame of rpc.serverStream(
      LayoutService.method.watchLayout,
      { coreIds: [...coreIds], resumeCursor: resumeCursor ?? { generation: "", seq: 0 } },
      { signal, priority: "metadata", compressible: true },
    )) {
      const cursor = readCursor(frame.cursor);
      if (frame.caughtUp) {
        const reached = readCursor(frame.caughtUp.cursor) ?? cursor;
        if (!reached || caughtUp) continue;
        caughtUp = true;
        last = reached;
        if (initial) {
          const views = initial;
          initial = undefined;
          yield { kind: "snapshot", cursor: reached, apply: () => views };
        }
        yield { kind: "caught-up", cursor: reached };
        continue;
      }
      const coreId = frame.patch?.coreId || frame.coreId || coreIds[0];
      if (!coreId) continue;
      if (frame.patch) {
        if (!cursor || !last) continue;
        const from = last;
        const operations: unknown = JSON.parse(frame.patch.patchJson);
        last = cursor;
        yield {
          kind: "changes",
          from,
          cursor,
          apply(views) {
            const before = views[coreId];
            if (!before) return views;
            return { ...views, [coreId]: parseLayoutView(applyTopicPatch(before, operations)) };
          },
        };
      } else if (frame.snapshot) {
        const view = decodeLayoutView(frame);
        if (!caughtUp) {
          initial = { ...initial, [coreId]: view };
          last = cursor ?? last;
        } else if (cursor && last) {
          const from = last;
          last = cursor;
          yield {
            kind: "changes",
            from,
            cursor,
            apply: (views) => ({ ...views, [coreId]: view }),
          };
        }
      }
    }
  } catch (error) {
    if (
      isDaemonRpcError(error) &&
      (error.status === StatusCode.UNAVAILABLE ||
        error.domainCode === CORE_UNAVAILABLE_DOMAIN_CODE ||
        error.domainCode === LAYOUT_UNAVAILABLE_DOMAIN_CODE)
    )
      throw new TopicUnavailable();
    throw error;
  } finally {
    rpc.dispose();
  }
}

/** Live layouts of the given cores, shared by every view that asks for the same cores. */
export function layoutsTopic(coreIds: readonly string[]): ChannelTopic<LayoutViews> {
  return {
    key: topicKey(LayoutService.method.watchLayout, { coreIds }),
    name: "layouts",
    open: (session, cursor, signal) => openLayouts(session, coreIds, cursor, signal),
  };
}
