// Agent brand icons ported from herdr-app (defaults/icons and defaults/programs.json).
// See apps/web/licenses/agent-icons/LICENSES.md for third-party icon attributions and licenses.
// React-free module so icon lookup and geometry stay pure and testable.

import { AGENT_ICON_CATALOG_A } from "./catalog-entries-a.ts";
import { AGENT_ICON_CATALOG_B } from "./catalog-entries-b.ts";
import type { AgentIconEntry, AgentIconId } from "./catalog-types.ts";

export type { AgentIconEntry, AgentIconId, AgentIconShape } from "./catalog-types.ts";

export const AGENT_ICON_CATALOG: readonly AgentIconEntry[] = [
  ...AGENT_ICON_CATALOG_A,
  ...AGENT_ICON_CATALOG_B,
];

const BY_ID: ReadonlyMap<AgentIconId, AgentIconEntry> = new Map(
  AGENT_ICON_CATALOG.map((entry) => [entry.id, entry]),
);

const BY_ALIAS: ReadonlyMap<string, AgentIconEntry> = (() => {
  const map = new Map<string, AgentIconEntry>();
  for (const entry of AGENT_ICON_CATALOG) {
    map.set(entry.id, entry);
    for (const alias of entry.aliases) map.set(alias, entry);
  }
  return map;
})();

const FALLBACK_AGENT: AgentIconEntry = BY_ID.get("agent") ?? {
  id: "agent",
  name: "Agent",
  aliases: [],
  tint: true,
  kind: "shapes",
  viewBox: "0 0 24 24",
  stroke: true,
  shapes: [],
};

const FALLBACK_SHELL: AgentIconEntry = BY_ID.get("shell") ?? {
  id: "shell",
  name: "Shell",
  aliases: [],
  tint: true,
  kind: "shapes",
  viewBox: "0 0 24 24",
  stroke: true,
  shapes: [],
};

export interface ResolvedAgentIcon {
  readonly entry: AgentIconEntry;
  readonly label: string;
}

/**
 * Resolves a core `status.app` identifier into its icon entry and accessible label.
 * Known agents match by canonical id or alias (case-insensitive). Unknown non-empty agent strings
 * keep their label and use the generic Agent mark; missing/empty values use `fallback` ("shell" or "agent").
 */
export function resolveAgentIcon(
  agent: string | null | undefined,
  fallback: "shell" | "agent" = "shell",
): ResolvedAgentIcon {
  const trimmed = agent?.trim();
  if (!trimmed) {
    const entry = fallback === "agent" ? FALLBACK_AGENT : FALLBACK_SHELL;
    return { entry, label: entry.name };
  }
  const matched = BY_ALIAS.get(trimmed.toLowerCase());
  if (matched) return { entry: matched, label: matched.name };
  return { entry: FALLBACK_AGENT, label: trimmed };
}
