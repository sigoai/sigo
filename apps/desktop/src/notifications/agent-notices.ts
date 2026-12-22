import type { InboxEntrySliceVm } from "sigo-native";

import type { NotificationSettings } from "./notification-settings.ts";

/** Older news belongs in Inbox: it changed while Sigo was closed, asleep, or disconnected. */
const FRESH_MS = 60_000;

export interface AgentNotice {
  readonly id: string;
  readonly coreId: string;
  readonly terminalId: string;
  readonly title: string;
  readonly body: string;
}

const BODIES: Readonly<Record<string, { kind: keyof NotificationSettings; body: string }>> = {
  "Needs you": { kind: "needsYou", body: "Needs you" },
  Error: { kind: "needsYou", body: "Stopped on an error" },
  Done: { kind: "done", body: "Done" },
};

/** Same rule as phone alerts: a muted, read, or snoozed entry stays quiet (ADR-0007). */
function noticeOf(entry: InboxEntrySliceVm) {
  if (entry.muted || entry.snoozed || !entry.unread) return undefined;
  return BODIES[entry.state];
}

/**
 * Compares Inbox entries with what was announced before. `announced` maps a notice id to the turn
 * and request it was about, and is updated in place.
 */
export function collectAgentNotices(
  entries: readonly InboxEntrySliceVm[],
  announced: Map<string, string>,
  settings: NotificationSettings,
  nowMs: number,
): { readonly show: readonly AgentNotice[]; readonly withdraw: readonly string[] } {
  const show: AgentNotice[] = [];
  const withdraw: string[] = [];
  for (const entry of entries) {
    const id = JSON.stringify([entry.coreId, entry.terminalId]);
    const notice = noticeOf(entry);
    if (!notice) {
      if (announced.delete(id)) withdraw.push(id);
      continue;
    }
    const subject = `${entry.state}:${entry.turn}:${entry.request?.createdAt ?? ""}`;
    if (announced.get(id) === subject) continue;
    announced.set(id, subject);
    if (!settings[notice.kind] || nowMs - entry.since > FRESH_MS) continue;
    show.push({
      id,
      coreId: entry.coreId,
      terminalId: entry.terminalId,
      title: entry.title || entry.agent,
      body: notice.body,
    });
  }
  return { show, withdraw };
}

/** Terminal named by a notice id. A press can also carry an id from an older version. */
export function noticeTarget(id: string): readonly [coreId: string, terminalId: string] | null {
  try {
    const value: unknown = JSON.parse(id);
    if (!Array.isArray(value)) return null;
    const [coreId, terminalId]: readonly unknown[] = value;
    return typeof coreId === "string" && typeof terminalId === "string"
      ? [coreId, terminalId]
      : null;
  } catch {
    return null;
  }
}
