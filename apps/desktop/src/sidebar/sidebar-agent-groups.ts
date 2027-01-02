import {
  type AgentGroup,
  type AgentGroupOptions,
  type AgentSort,
  buildAgentGroups as groupAgents,
  formatRelativeTime,
} from "@sigo/commands/agent-groups";
import { loanLabel } from "@sigo/commands/lending";

import type { SidebarAgent } from "./sidebar-agents.ts";
import { PLAIN_ROW, type SidebarAgentTarget, type SidebarRow } from "./sidebar-row.ts";

export { groupRows, isGroupOpen, WITHOUT_TAB_GROUP } from "@sigo/commands/agent-groups";
export type SidebarSort = AgentSort;
export type SidebarAgentsOptions = AgentGroupOptions;
export type SidebarAgentGroup = AgentGroup<SidebarRow, SidebarAgentTarget>;

function agentRow(agent: SidebarAgent, nowMs: number, withPlace: boolean): SidebarRow {
  const { target, title, program, place, state, off } = agent;
  const loan = target.entry?.loan;
  return {
    ...PLAIN_ROW,
    key: agent.key,
    target: { kind: "agent", agent: target },
    name: title,
    lead: withPlace ? place.name : "",
    bot: place.bot,
    program,
    lender: loan ? { ...loan.avatar, label: loanLabel(loan), ...(off && { tone: null }) } : null,
    unread: Boolean(target.entry?.unread) && !off,
    off,
    quiet: state === "idle",
    state,
    extra: formatRelativeTime(agent.since, nowMs),
  };
}

/** Attach native row and menu targets to the shared groups. */
export function buildAgentGroups(
  agents: readonly SidebarAgent[],
  options: SidebarAgentsOptions,
): readonly SidebarAgentGroup[] {
  return groupAgents(agents, options).map((group) => ({
    key: group.key,
    label: group.label,
    state: group.state,
    count: group.count,
    tail: group.tail,
    withPlace: group.withPlace,
    members: group.members.map((agent) => agent.target),
    families: group.families.map(({ row, helpers }) => ({
      row: agentRow(row, options.nowMs, group.withPlace),
      helpers: helpers.map((helper) =>
        Object.assign(agentRow(helper, options.nowMs, false), {
          level: 3 as const,
          quiet: true,
          extra: "",
        }),
      ),
    })),
  }));
}
