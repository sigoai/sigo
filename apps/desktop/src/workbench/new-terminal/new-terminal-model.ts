import type { LayoutCommand } from "sigo-native";
import type { AgentAvailabilityVm } from "sigo-native";

import { spaceIntent, type SpaceRef } from "../../shell/space-ref.ts";

export type NewTerminalAgentKey = "claude" | "codex" | "opencode" | "antigravity" | "pi" | "shell";
export type NewTerminalPlacement = "newTab" | "splitRight" | "splitBelow";

export interface NewTerminalAgent {
  readonly key: NewTerminalAgentKey;
  readonly label: string;
  /** What the terminal runs. Empty: the person's shell. */
  readonly command: string;
}

export interface NewTerminalSubmitInput {
  /** `null` when no Space can be reached: the core in front decides. */
  readonly space: SpaceRef | null;
  readonly command: string;
  readonly name: string;
  readonly placement: NewTerminalPlacement;
}

export const NO_AGENT: NewTerminalAgent = { key: "shell", label: "No agent", command: "" };

/** What a terminal can start with, in the order of the board. */
export const NEW_TERMINAL_AGENTS: readonly NewTerminalAgent[] = [
  { key: "claude", label: "Claude Code", command: "claude" },
  { key: "codex", label: "Codex", command: "codex" },
  { key: "opencode", label: "OpenCode", command: "opencode" },
  { key: "antigravity", label: "Antigravity", command: "agy" },
  { key: "pi", label: "Pi", command: "pi" },
  NO_AGENT,
];

/** The agents the chosen computer does not have. One nobody knows about is offered. */
export function missingAgents(
  availability: AgentAvailabilityVm | null,
): readonly NewTerminalAgent[] {
  return NEW_TERMINAL_AGENTS.filter(
    ({ key }) => key !== "shell" && availability?.[key] === "missing",
  );
}

/** `Codex is not installed on Mac mini.` */
export function missingAgentsHint(
  missing: readonly NewTerminalAgent[],
  computerName: string,
): string {
  if (missing.length === 0) return "";
  const names = missing.map(({ label }) => label);
  const last = names.at(-1) ?? "";
  const listed = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${last}` : last;
  return `${listed} ${names.length > 1 ? "are" : "is"} not installed on ${computerName}.`;
}

/** The `SigoLayout.dispatch` payload that opens the terminal. */
export function buildCreateTerminalIntent(input: NewTerminalSubmitInput): LayoutCommand {
  const command = input.command.trim();
  const name = input.name.trim();
  const runs = { ...(command && { command }), ...(name && { name }) };
  if (input.placement !== "newTab") {
    return {
      type: "createSplit",
      direction: input.placement === "splitRight" ? "right" : "down",
      ...runs,
    };
  }
  return { type: "createTab", ...(input.space && spaceIntent(input.space)), ...runs };
}
