import type { InboxEntrySliceVm, InboxTargetVm } from "sigo-native";

import { inboxTargetSchema } from "../inbox/index.ts";
import type { NotificationSettings } from "./notification-settings.ts";

/** Older news belongs in Inbox: it changed while Sigo was closed, asleep, or disconnected. */
const FRESH_MS = 60_000;

export interface AgentNotice {
  readonly id: string;
  readonly target: InboxTargetVm;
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

/** A notice id is its target as JSON, so a press names what to open after a restart too. */
function noticeId(target: InboxTargetVm): string {
  return JSON.stringify(inboxTargetSchema.parse(target));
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
  const listed = new Set<string>();
  for (const entry of entries) {
    const id = noticeId(entry.target);
    listed.add(id);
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
      target: entry.target,
      title: entry.title || entry.agent || entry.spaceName,
      body: notice.body,
    });
  }
  // A finished Bot task leaves Inbox once read, and a Local Task once answered, so the row cannot withdraw the notice itself.
  for (const id of announced.keys()) {
    const kind = noticeTarget(id)?.kind;
    if (listed.has(id) || !kind || kind === "terminal") continue;
    announced.delete(id);
    withdraw.push(id);
  }
  return { show, withdraw };
}

/** What a notice id names. A press can also carry an id from an older version, which names nothing. */
export function noticeTarget(id: string): InboxTargetVm | null {
  try {
    return inboxTargetSchema.safeParse(JSON.parse(id)).data ?? null;
  } catch {
    return null;
  }
}
