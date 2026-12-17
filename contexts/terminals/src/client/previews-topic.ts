import {
  CORE_UNAVAILABLE_DOMAIN_CODE,
  createDaemonRpcClient,
  isDaemonRpcError,
  PREVIEW_UNAVAILABLE_DOMAIN_CODE,
  StatusCode,
  TerminalDirectoryService,
} from "@sigo/daemon-protocol";
import {
  topicKey,
  TopicUnavailable,
  type ChannelTopic,
  type TopicPublication,
} from "@sigo/relay/channel-client";
import type { TopicCursor } from "@sigo/relay/contract";
import type { Session } from "@sigo/secure-channel";

import type { TerminalPreviewsRequest } from "../contract.ts";

/** Last screen lines by terminal key. */
export type TerminalPreviews = Record<string, string>;

function readCursor(
  cursor: { readonly generation: string; readonly seq: number } | undefined,
): TopicCursor | undefined {
  return cursor && cursor.generation && cursor.seq > 0
    ? { generation: cursor.generation, seq: cursor.seq }
    : undefined;
}

async function* openPreviews(
  session: Session,
  { references, lines }: TerminalPreviewsRequest,
  resumeCursor: TopicCursor | undefined,
  signal: AbortSignal,
): AsyncGenerator<TopicPublication<TerminalPreviews>, void, undefined> {
  const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
  let last = resumeCursor;
  let caughtUp = false;
  try {
    for await (const { event, cursor: sent, revision } of rpc.serverStream(
      TerminalDirectoryService.method.streamTerminalPreviews,
      {
        references,
        ...(lines !== undefined && { lines }),
        resumeCursor: resumeCursor ?? { generation: "", seq: 0 },
      },
      { signal, priority: "metadata", compressible: true },
    )) {
      const cursor = readCursor(sent);
      if (event.case === "caughtUp") {
        const reached = readCursor(event.value.cursor) ?? cursor ?? last;
        if (caughtUp || !reached) continue;
        caughtUp = true;
        last = reached;
        yield { kind: "caught-up", cursor: reached };
      } else if (event.case === "snapshot") {
        last = cursor ?? { generation: crypto.randomUUID(), seq: revision };
        const previews = { ...event.value.previews };
        yield { kind: "snapshot", cursor: last, apply: () => previews };
      } else if (event.case === "delta" && cursor && last) {
        const from = last;
        last = cursor;
        const { removes, upserts } = event.value;
        yield {
          kind: "changes",
          from,
          cursor,
          apply(before) {
            const kept = Object.entries(before).filter(([key]) => !removes.includes(key));
            return { ...Object.fromEntries(kept), ...upserts };
          },
        };
      }
    }
  } catch (error) {
    if (
      isDaemonRpcError(error) &&
      (error.status === StatusCode.UNAVAILABLE ||
        error.domainCode === PREVIEW_UNAVAILABLE_DOMAIN_CODE ||
        error.domainCode === CORE_UNAVAILABLE_DOMAIN_CODE)
    )
      throw new TopicUnavailable();
    throw error;
  } finally {
    rpc.dispose();
  }
}

/** Live previews of the given terminals, shared by every view that asks for the same ones. */
export function terminalPreviewsTopic(
  request: TerminalPreviewsRequest,
): ChannelTopic<TerminalPreviews> {
  return {
    key: topicKey(TerminalDirectoryService.method.streamTerminalPreviews, request),
    name: "terminal-previews",
    open: (session, cursor, signal) => openPreviews(session, request, cursor, signal),
  };
}
