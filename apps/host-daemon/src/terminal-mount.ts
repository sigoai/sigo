import type { CoreObservationRoute } from "@sigo/environment/server";
import {
  TERMINAL_HISTORY_LINES,
  type ControlRecord,
  type TakeResult,
  type TerminalControlEvent,
  type TerminalReference,
  type UpstreamRecord,
} from "@sigo/terminals/contract";

import type { MountImages } from "./terminal-data-images.ts";
import type { TerminalReplay } from "./terminal-replay.ts";

/** Upstream record targeting a specific mount (channel-level `budget` bypasses per-mount queues). */
export type MountRecord = Exclude<UpstreamRecord, { kind: "budget" }>;

export interface Lease {
  generation: string;
  receipt: string;
  epoch: number;
}

export interface Mount {
  id: number;
  reference: TerminalReference;
  controller: AbortController;
  visible: boolean;
  /** Omit history on initial screen (mount record bit 1). */
  screenOnly: boolean;
  visibilityRevision: number;
  /** Stream identity and current generation assigned by TerminalControl (available after the first control event). */
  streamId?: string;
  generation?: string;
  epoch: number;
  last?: ControlRecord;
  lease?: Lease;
  /** Core instance currently being observed (image landing checks this stays the same instance). */
  route?: CoreObservationRoute;
  /** Cell size in device pixels last declared by the client (revision 2 `cell`); reported to core whenever this mount holds a lease (SIGO-353). */
  cell?: { width: number; height: number };
  /** Default colors (0xRRGGBB) last declared by the client (revision 7 `colors`); reported with the cell for core's color answers. */
  colors?: { fg: number; bg: number; cursor: number };
  images?: MountImages;
  replay?: ReturnType<TerminalReplay["open"]>;
  /** Resolves once the control projection is ready (first control event) or the mount ends; early takes wait for it (review B8). */
  watching: Promise<void>;
  settleWatching: () => void;
}

export function historyFor(mount: Mount): number | undefined {
  return mount.screenOnly
    ? undefined
    : TERMINAL_HISTORY_LINES[mount.visible ? "recent" : "background"];
}

export function pendingWatch(): Pick<Mount, "watching" | "settleWatching"> {
  let settleWatching!: () => void;
  const watching = new Promise<void>((resolve) => (settleWatching = resolve));
  return { watching, settleWatching };
}

export function controlRecord(
  mount: Mount,
  event: TerminalControlEvent,
  takeId: number,
  take: TakeResult,
): ControlRecord {
  const base = {
    kind: "control",
    mountId: mount.id,
    epoch: mount.epoch,
    takeId,
    take,
    viewers: event.viewers ?? [],
  } as const;
  if (event.owner === "other" && event.holder)
    return { ...base, owner: "other", holder: event.holder };
  return { ...base, owner: event.owner === "self" ? "self" : "none" };
}
