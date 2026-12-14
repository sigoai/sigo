import { diffTopicValue, type TopicCursor } from "@sigo/relay/contract";
import type { TerminalPreviewsRequest } from "@sigo/terminals/contract";
import { readTerminalPreviews, type TerminalControl } from "@sigo/terminals/server";

import { readOnChange, streamTopic, TopicReplays } from "./topic-replay.ts";
import type { WorkbenchAccess, WorkbenchOptions } from "./workbench.ts";

const REFRESH_DELAY_MS = 120;
const topics = new WeakMap<TerminalControl, TopicReplays<Record<string, string>>>();

export function streamTerminalPreviews(
  options: Pick<WorkbenchOptions, "terminalControl" | "coreSessions" | "environmentId">,
  request: TerminalPreviewsRequest,
  access: WorkbenchAccess,
  signal?: AbortSignal,
  cursor?: TopicCursor,
): Response {
  const { terminalControl, coreSessions, environmentId } = options;
  const references = [
    ...new Map(
      request.references
        .filter((reference) => reference.environmentId === environmentId)
        .map((reference) => [JSON.stringify([reference.coreId, reference.address]), reference]),
    ).entries(),
  ].sort(([a], [b]) => a.localeCompare(b));
  const histories = topics.get(terminalControl) ?? new TopicReplays<Record<string, string>>();
  topics.set(terminalControl, histories);
  const replay = histories.for(JSON.stringify([references.map(([key]) => key), request.lines]));
  if (!replay) return Response.json({ error: "preview_unavailable" }, { status: 503 });
  const targets = references.map(([, reference]) => reference);
  return streamTopic({
    source: {
      open(signal) {
        return readOnChange(
          signal,
          () => readTerminalPreviews(coreSessions, environmentId, targets, signal, request.lines),
          (notify) => {
            let timer: ReturnType<typeof setTimeout> | undefined;
            function invalidate() {
              if (signal.aborted || timer !== undefined) return;
              timer = setTimeout(() => {
                timer = undefined;
                notify();
              }, REFRESH_DELAY_MS);
            }
            for (const reference of targets) {
              void (async () => {
                try {
                  // Draining the shared observation only supplies screen invalidations. It has no
                  // viewer lease or input authority and never retains terminal bytes for thumbnails.
                  for await (const _event of terminalControl.observe(reference, signal))
                    invalidate();
                } finally {
                  invalidate();
                }
              })().catch(() => undefined);
            }
            return () => clearTimeout(timer);
          },
        );
      },
    },
    replay,
    cursor,
    signal,
    access,
    snapshot: (previews) => ({ value: previews }),
    diff: diffTopicValue,
  });
}
