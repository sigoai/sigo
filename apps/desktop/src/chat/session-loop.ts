import { SigoChat } from "sigo-native";

import {
  type ChatRowVm,
  type ConversationSnapshotVm,
  parseConversationSnapshot,
  reconcileChatRows,
} from "./types.ts";

export interface ChatSessionSlot {
  ensure(terminalId: string): void;
  sessionId(): string | undefined;
  dispose(): void;
}

/**
 * Manages the lifecycle of one pane's `SigoChat` session and pumps per-session `nextSnapshot`
 * updates into `onSnapshot` without polling, `!Send` callbacks, or touching global shell signals.
 * Row identity reconciliation runs inside the slot so stable rows keep referential identity
 * across streaming snapshots for virtualized `<List>` diffing.
 */
export function createChatSessionSlot(
  paneId: string,
  onSnapshot: (snapshot: ConversationSnapshotVm) => void,
  onError: (message: string) => void,
): ChatSessionSlot {
  let active = false;
  let currentSessionId: string | undefined;
  let lastRows: readonly ChatRowVm[] = [];

  const deliver = (raw: ConversationSnapshotVm) => {
    const mergedRows = reconcileChatRows(lastRows, raw.rows);
    lastRows = mergedRows;
    onSnapshot({
      ...raw,
      rows: mergedRows,
    });
  };

  return {
    ensure(terminalId: string) {
      if (currentSessionId !== undefined || terminalId.length === 0) return;
      let sessionId = "";
      try {
        sessionId = SigoChat.open(paneId, terminalId, "", "");
      } catch (err) {
        onError(err instanceof Error ? err.message : String(err));
        return;
      }

      currentSessionId = sessionId;
      active = true;
      let version = 0;

      const initial = parseConversationSnapshot(SigoChat.snapshot(sessionId));
      if (initial) {
        version = initial.version;
        deliver(initial);
      }

      const pump = async () => {
        for (;;) {
          if (!active) break;
          const raw = await SigoChat.nextSnapshot(sessionId, version);
          if (!active || raw.length === 0) break;
          const parsed = parseConversationSnapshot(raw);
          if (parsed) {
            version = parsed.version;
            deliver(parsed);
          }
        }
      };
      void pump();
    },

    sessionId() {
      return currentSessionId;
    },

    dispose() {
      if (!active || currentSessionId === undefined) return;
      const sid = currentSessionId;
      active = false;
      currentSessionId = undefined;
      lastRows = [];
      SigoChat.close(sid);
    },
  };
}
