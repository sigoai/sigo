// Reusable periodic `pane.metrics` poller and layout grid seed helper for desktop-nsh gates (SIGO-1058).
import type { NativeDesktopClient } from "../../../tests/desktop-native-fixture.ts";
import type { LayoutSpaceSeed } from "../../workbench-94/topology.ts";

export interface PaneMetricsPoller {
  stop(): Promise<number[]>;
}

/**
 * Periodically sample `lastPresentUs` (converted to ms) across `paneIds` over the automation
 * socket without busy loops. Returns all positive present latency samples on `stop()`.
 */
export function startPanePresentPoller(params: {
  readonly client: NativeDesktopClient | null;
  readonly paneIds: readonly string[];
  readonly intervalMs: number;
}): PaneMetricsPoller {
  const samplesMs: number[] = [];
  if (!params.client) {
    return {
      async stop() {
        return samplesMs;
      },
    };
  }
  const client = params.client;
  let stopped = false;
  let inFlight: Promise<void> | undefined;

  const pollOnce = async () => {
    for (const paneId of params.paneIds) {
      if (stopped) return;
      const metrics = await client.paneMetrics(paneId).catch(() => undefined);
      if (metrics && metrics.lastPresentUs > 0) {
        samplesMs.push(metrics.lastPresentUs / 1000);
      }
    }
  };

  const tick = () => {
    if (stopped || inFlight) return;
    inFlight = pollOnce().finally(() => {
      inFlight = undefined;
    });
  };

  tick();
  const timer = setInterval(tick, params.intervalMs);

  return {
    async stop(): Promise<number[]> {
      stopped = true;
      clearInterval(timer);
      if (inFlight) await inFlight;
      return samplesMs;
    },
  };
}

/** Build a uniform cols x rows layout grid space seed for a list of terminal addresses. */
export function buildGridSpaceSeed(params: {
  readonly spaceId: string;
  readonly spaceName: string;
  readonly tabId: string;
  readonly tabName: string;
  readonly addresses: readonly string[];
  readonly cols: number;
  readonly rows: number;
}): LayoutSpaceSeed {
  const { addresses, cols, rows } = params;
  if (addresses.length === 1) {
    return {
      id: params.spaceId,
      name: params.spaceName,
      folder: "",
      tabs: [
        {
          id: params.tabId,
          name: params.tabName,
          root: { id: "pane-0", type: "block", content: { terminal: addresses[0] ?? "" } },
        },
      ],
    };
  }
  const makeLeaf = (index: number) => ({
    id: `pane-${index}`,
    type: "block" as const,
    content: { terminal: addresses[index] ?? "" },
  });
  if (rows === 1) {
    return {
      id: params.spaceId,
      name: params.spaceName,
      folder: "",
      tabs: [
        {
          id: params.tabId,
          name: params.tabName,
          root: {
            id: "split-row-0",
            type: "row",
            children: addresses.map((_, idx) => makeLeaf(idx)),
          },
        },
      ],
    };
  }
  return {
    id: params.spaceId,
    name: params.spaceName,
    folder: "",
    tabs: [
      {
        id: params.tabId,
        name: params.tabName,
        root: {
          id: "split-col-root",
          type: "column",
          children: Array.from({ length: rows }, (_, r) => ({
            id: `split-row-${r}`,
            type: "row" as const,
            children: Array.from({ length: cols }, (_, c) => makeLeaf(r * cols + c)).filter(
              (_, c) => r * cols + c < addresses.length,
            ),
          })),
        },
      },
    ],
  };
}
