import { isFilePane, isTerminalPane, paneName, type LayoutNode } from "@sigo/layout/contract";
import {
  terminalPreviewKey,
  type InboxEntry,
  type TerminalDirectory,
  type TerminalReference,
} from "@sigo/terminals/contract";

import type { ComputerInbox } from "../inbox/account-inbox-feed.ts";
import { elapsedSpan } from "../inbox/inbox-view.ts";
import type { TerminalPlace } from "../terminal-link.ts";
import type { Status } from "../ui/index.ts";
import { terminalLabel, terminalPlaceOf } from "./space-views.ts";

// Pure layout geometry and Inbox-status projection helpers shared by IOSSpaces mini-maps and IOSSpaceDetail live pane maps.

const STATUS_PRIORITY: Record<Status, number> = {
  attention: 3,
  active: 2,
  done: 1,
  idle: 0,
};

export interface PaneStatusLookup {
  statusOf(environmentId: string, coreId: string, address: string): Status;
  entryOf(environmentId: string, coreId: string, address: string): InboxEntry | undefined;
}

/** O(1) lookup from `(environmentId, coreId, address)` to the latest live Inbox entry and canonical status. */
export function buildPaneStatusLookup(inboxes: readonly ComputerInbox[]): PaneStatusLookup {
  const entries = new Map<string, InboxEntry>();
  for (const { inbox } of inboxes) {
    for (const entry of inbox?.entries ?? []) {
      const { environmentId, coreId, terminalId: address } = entry.reference;
      entries.set(`${environmentId}:${coreId}:${address}`, entry);
    }
  }
  return {
    entryOf(environmentId, coreId, address) {
      return entries.get(`${environmentId}:${coreId}:${address}`);
    },
    statusOf(environmentId, coreId, address) {
      return entries.get(`${environmentId}:${coreId}:${address}`)?.group ?? "idle";
    },
  };
}

/** Positive split weight for a layout child node; defaults to 1 when omitted or invalid. */
export function nodeWeight(node: LayoutNode): number {
  const weight = node.size?.weight;
  return typeof weight === "number" && Number.isFinite(weight) && weight > 0 ? weight : 1;
}

/** Highest-urgency status across all terminal panes in a tab tree (`attention > active > done > idle`). */
export function tabUrgencyStatus(
  root: LayoutNode,
  environmentId: string,
  coreId: string,
  lookup: PaneStatusLookup,
): Status {
  let best: Status = "idle";
  function visit(node: LayoutNode): void {
    if (node.type === "row" || node.type === "column") {
      for (const child of node.children ?? []) visit(child);
      return;
    }
    if (isTerminalPane(node) && node.content?.terminal) {
      const candidate = lookup.statusOf(environmentId, coreId, node.content.terminal);
      if (STATUS_PRIORITY[candidate] > STATUS_PRIORITY[best]) best = candidate;
    }
  }
  visit(root);
  return best;
}

/** Count visible leaf panes in a tab tree (terminal panes, file panes, and preserved non-empty blocks). */
export function countLayoutPanes(root: LayoutNode): number {
  if (root.type === "row" || root.type === "column") {
    return (root.children ?? []).reduce((sum, child) => sum + countLayoutPanes(child), 0);
  }
  if (isTerminalPane(root) || isFilePane(root)) return 1;
  if (
    root.type === "block" &&
    root.content !== null &&
    root.content !== undefined &&
    Object.keys(root.content).length > 0
  ) {
    return 1;
  }
  return 0;
}

/** Compact duration label matching IOSSpaceDetail (`4m`, `2h`, `3d`); returns empty string under 1 minute. */
export function compactElapsed(since: number | null, now: number): string {
  const span = elapsedSpan(since, now);
  if (!span || span.kind === "just-now") return "";
  if (span.kind === "minutes") return `${span.count}m`;
  if (span.kind === "hours") return `${span.count}h`;
  return `${span.count}d`;
}

/** Footer text shown at the bottom of a live pane card (IOSSpaceDetail). */
export function paneFooterText(
  entry: InboxEntry | undefined,
  live: boolean,
  now: number,
): string | undefined {
  if (!live) return "Exited";
  if (!entry) return undefined;
  const duration = compactElapsed(entry.since, now);
  const suffix = duration ? ` · ${duration}` : "";
  if (entry.group === "attention") {
    return entry.state === "error" ? `Error${suffix}` : `Waiting for reply${suffix}`;
  }
  if (entry.group === "active") return `In progress${suffix}`;
  if (entry.group === "done") return `Done${suffix}`;
  return undefined;
}

/** Fallback text shown inside a pane thumbnail while the live screen snapshot is loading or unsupported. */
export function paneFallbackPreview(
  entry: InboxEntry | undefined,
  live: boolean,
): string | undefined {
  if (entry?.message?.trim()) return entry.message.trim();
  if (!live) return "Terminal process has exited.";
  return undefined;
}

export interface LivePaneDescriptor {
  readonly nodeId: string;
  readonly kind: "terminal" | "file" | "unknown";
  readonly title: string;
  readonly status: Status;
  readonly live: boolean;
  readonly reference?: TerminalReference | undefined;
  readonly place?: TerminalPlace | undefined;
  readonly preview?: string | undefined;
  readonly footer?: string | undefined;
}

function fileBasename(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  const parts = trimmed.split(/[\\/]/);
  return parts.at(-1) || path;
}

/** Resolve a single leaf LayoutNode into a renderable pane descriptor. */
export function describeLayoutPane(
  node: LayoutNode,
  directory: TerminalDirectory | undefined,
  environmentId: string,
  coreId: string,
  lookup: PaneStatusLookup,
  previews: Readonly<Record<string, string>>,
  now: number,
): LivePaneDescriptor {
  if (isTerminalPane(node) && node.content?.terminal) {
    const address = node.content.terminal;
    const core = directory?.cores.find((candidate) => candidate.coreId === coreId);
    const terminal = core?.terminals.find((candidate) => candidate.terminalId === address);
    const entry = lookup.entryOf(environmentId, coreId, address);
    const live = terminal ? terminal.state === "live" : entry !== undefined;
    const title =
      paneName(node) || (terminal ? terminalLabel(terminal) : (entry?.title ?? address));
    const livePreview = previews[terminalPreviewKey(coreId, address)];
    const preview = livePreview?.trim() ? livePreview : paneFallbackPreview(entry, live);
    return {
      nodeId: node.id,
      kind: "terminal",
      title,
      status: live ? (entry?.group ?? "idle") : "idle",
      live,
      reference: { environmentId, coreId, terminalId: address },
      place: terminal ? terminalPlaceOf(terminal, directory?.name ?? "") : undefined,
      preview,
      footer: paneFooterText(entry, live, now),
    };
  }
  if (isFilePane(node)) {
    const filePath = node.content?.file?.path ?? "";
    return {
      nodeId: node.id,
      kind: "file",
      title: fileBasename(filePath) || "File",
      status: "idle",
      live: false,
      preview: filePath || undefined,
      footer: "File pane · View on computer",
    };
  }
  return {
    nodeId: node.id,
    kind: "unknown",
    title: node.title?.trim() || "Unsupported pane",
    status: "idle",
    live: false,
    footer: "Preserved in shared layout",
  };
}

export interface SplitAnchor {
  readonly paneId: string;
  readonly terminal: string | null;
  readonly direction: "right" | "down";
}

/**
 * Pick an anchor pane and split direction when adding `+ Terminal` to the current tab:
 * splits the last pane vertically (`down`) when already side-by-side or horizontally (`right`) for a single pane.
 */
export function nextSplitTarget(root: LayoutNode): SplitAnchor | undefined {
  let lastBlock: LayoutNode | undefined;
  let lastTerminal: string | null = null;
  function visit(node: LayoutNode): void {
    if (node.type === "row" || node.type === "column") {
      for (const child of node.children ?? []) visit(child);
      return;
    }
    if (node.type === "block") {
      lastBlock = node;
      if (node.content?.terminal) lastTerminal = node.content.terminal;
    }
  }
  visit(root);
  if (!lastBlock) return undefined;
  // Single pane splits side-by-side on desktop (`right`); existing row splits append downward (`down`) in the right column.
  const direction: "right" | "down" = root.type === "row" ? "down" : "right";
  return { paneId: lastBlock.id, terminal: lastTerminal, direction };
}
