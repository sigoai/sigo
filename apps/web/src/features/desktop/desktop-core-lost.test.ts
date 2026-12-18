import type { CoreLogEntry } from "@sigo/environment/contract";
import { expect, test } from "vitest";

import { formatCoreLogSummary } from "./desktop-core-lost.tsx";

test("formats connection log entries by scope, outcome code, and retry attempt", () => {
  const entries: CoreLogEntry[] = [
    {
      at: 2_000,
      kind: "reconnecting",
      scope: "terminal_host",
      stage: "close",
      code: "host_disconnected",
      outcome: "reconnecting",
      attempt: 1,
      detail: "terminal_host",
    },
    {
      at: 2_500,
      kind: "reconnecting",
      scope: "companion",
      stage: "close",
      code: "companion_exited",
      outcome: "reconnecting",
      attempt: 1,
      detail: "companion",
    },
    {
      at: 3_000,
      kind: "unreachable",
      scope: "local_core",
      stage: "heartbeat",
      code: "timeout",
      outcome: "failed",
      attempt: 2,
      detail: "/tmp/core/default.sock",
    },
  ];
  expect(entries.map(formatCoreLogSummary)).toEqual([
    "Terminal Host disconnected · Retry #1",
    "Computer service stopped · Retry #1",
    "/tmp/core/default.sock · Timed out · Retry #2",
  ]);
});
