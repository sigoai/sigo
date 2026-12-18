import type { TerminalReference } from "@sigo/terminals/contract";
import { useEffect, useState } from "react";

import type { ConversationsClient } from "../client.ts";

/**
 * Tracks a temporary detour from Chat to Terminal initiated via the Needs-the-terminal banner
 * (ADR-0086, SIGO-1035). While detouring, watches the conversation subscription and automatically
 * exits the detour once the terminal screen returns to normal input (`needsTerminal === undefined`).
 * Manual view switches call `clear()` so the pane stays in Terminal and never auto-returns.
 */
export function useNeedsTerminalDetour(
  client: ConversationsClient | undefined,
  reference: TerminalReference,
  enabled: boolean,
): {
  readonly active: boolean;
  readonly enter: () => void;
  readonly clear: () => void;
} {
  const [active, setActive] = useState(false);
  const { environmentId, coreId, terminalId } = reference;

  useEffect(() => {
    if (!active || !enabled || !client) return;
    return client.watch({ environmentId, coreId, terminalId }, (next) => {
      const stillNeeds =
        (next.status === "open" || next.status === "notStarted") &&
        next.needsTerminal !== undefined;
      if (!stillNeeds) setActive(false);
    });
  }, [active, client, coreId, enabled, environmentId, terminalId]);

  return {
    active: active && enabled,
    enter: () => setActive(true),
    clear: () => setActive(false),
  };
}
