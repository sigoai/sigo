// In progress ping memory (ADR-0047, SIGO-525): the 3-pulse ping plays when a terminal enters In progress or first appears in this
// app session, not whenever its status dot remounts (list rows recycle, screens remount on revisit). Remembers the last status each
// terminal's dot showed, keyed by terminal identity, for the life of the app process.
// Mirrors the web module `apps/web/src/ui/lib/status-pings.ts` (the shells share no UI library).
// React-free: status dots read `shouldPing` when their In progress glyph mounts and report what they show through `seen`.

/** Terminals remembered at most; the least recently seen are forgotten first (a forgotten terminal pings again like a new one). */
const STATUS_PING_LIMIT = 1024;

export interface StatusPings {
  /** Whether an In progress dot of `key` mounting now should ping: on first appearance, or when it last showed another status. */
  shouldPing(key: string): boolean;
  /** The dot of `key` now shows `status`. */
  seen(key: string, status: string): void;
}

export function createStatusPings(limit = STATUS_PING_LIMIT): StatusPings {
  const last = new Map<string, string>();
  return {
    shouldPing: (key) => last.get(key) !== "active",
    seen: (key, status) => {
      last.delete(key);
      last.set(key, status);
      while (last.size > limit) {
        const oldest = last.keys().next();
        if (oldest.done) break;
        last.delete(oldest.value);
      }
    },
  };
}

/** App-wide memory shared by every status dot. */
export const statusPings: StatusPings = createStatusPings();
