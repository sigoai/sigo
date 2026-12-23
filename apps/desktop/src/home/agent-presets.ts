import type { AgentAvailabilityVm } from "sigo-native";

/** An agent Home can start. `preset` is the id the Host knows it by. */
export interface AgentPreset {
  readonly preset: "claude" | "codex" | "openCode" | "antigravity";
  readonly availabilityKey: keyof AgentAvailabilityVm;
  readonly label: string;
}

const AGENT_PRESETS: readonly AgentPreset[] = [
  { preset: "claude", availabilityKey: "claude", label: "Claude Code" },
  { preset: "codex", availabilityKey: "codex", label: "Codex" },
  { preset: "openCode", availabilityKey: "opencode", label: "OpenCode" },
  { preset: "antigravity", availabilityKey: "antigravity", label: "Antigravity" },
];

/** The agents to offer. One whose presence is unknown is offered too: its terminal says more. */
export function installedAgents(availability: AgentAvailabilityVm | null): readonly AgentPreset[] {
  return AGENT_PRESETS.filter((agent) => availability?.[agent.availabilityKey] !== "missing");
}
