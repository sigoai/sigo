import { loanLabel } from "@sigo/commands/lending";

import { AGENT_STATE_WORDS } from "../ui/index.ts";
import type { SidebarAgent } from "./sidebar-agents.ts";
import {
  agentKey,
  isOpen,
  PLAIN_ROW,
  type SidebarAgentTarget,
  type SidebarFolds,
  type SidebarRow,
  type SidebarRowState,
  type SidebarTail,
  tailOf,
} from "./sidebar-row.ts";
import { formatRelativeTime } from "./spaces-model.ts";

export type SidebarSort = "need" | "space";

export interface SidebarAgentGroup {
  readonly key: string;
  readonly label: string;
  /** The state it stands for. `null` for Pinned and for a place. */
  readonly state: SidebarRowState | null;
  readonly count: number;
  /** Its agents without their helpers, folded or not. */
  readonly members: readonly SidebarAgentTarget[];
  /** What it hides while it is folded. */
  readonly tail: SidebarTail | null;
  readonly families: readonly SidebarAgentFamily[];
}

/** An agent and the ones that work for it, which show while one of them is in front. */
export interface SidebarAgentFamily {
  readonly row: SidebarRow;
  readonly helpers: readonly SidebarRow[];
}

export interface SidebarAgentsOptions {
  readonly sort: SidebarSort;
  readonly nowMs: number;
}

/** The last group. What is in it is not in the number beside `Agents` (decision 0184). */
export const WITHOUT_TAB_GROUP = "group:without-tab";

const DAY_MS = 86_400_000;

/** All but Snoozed stay while nobody is in them, so nothing jumps (decision 0195). */
const STATE_GROUPS: readonly (readonly [SidebarRowState, string])[] = [
  ["needs", AGENT_STATE_WORDS.needs],
  ["working", AGENT_STATE_WORDS.working],
  ["done", AGENT_STATE_WORDS.done],
  ["snoozed", "Snoozed"],
  ["idle", AGENT_STATE_WORDS.idle],
];

/** `front` is the row key of the agent in front, or empty. */
function familyInFront({ row, helpers }: SidebarAgentFamily, front: string): boolean {
  return front !== "" && [row, ...helpers].some(({ key }) => key === front);
}

/** Idle waits folded unless the agent in front is in it. What a person did wins. */
export function isGroupOpen(
  { key, state, families }: SidebarAgentGroup,
  folds: SidebarFolds,
  front: string,
): boolean {
  const byItself = state !== "idle" || families.some((family) => familyInFront(family, front));
  return isOpen(folds, key, byItself);
}

/** The rows of an open group. */
export function groupRows({ families }: SidebarAgentGroup, front: string): readonly SidebarRow[] {
  return families.flatMap((family) =>
    familyInFront(family, front) ? [family.row, ...family.helpers] : [family.row],
  );
}

function agentRow(agent: SidebarAgent, options: SidebarAgentsOptions, withPlace: boolean) {
  const { target, title, program, place, state, off } = agent;
  const loan = target.entry?.loan;
  const time = formatRelativeTime(agent.since, options.nowMs);
  return {
    ...PLAIN_ROW,
    key: agentKey(target),
    target: { kind: "agent", agent: target },
    name: title,
    under: target.request?.line ?? (withPlace ? place.name : ""),
    icon: target.request?.icon ?? null,
    program,
    lender: loan ? { ...loan.avatar, label: loanLabel(loan), ...(off && { tone: null }) } : null,
    unread: Boolean(target.entry?.unread) && !off,
    off,
    quiet: state === "idle",
    state,
    extra: time,
  } satisfies SidebarRow;
}

function isPinned(agent: SidebarAgent): boolean {
  return Boolean(agent.target.entry?.attention.pinned);
}

/** Left over from a closed tab: idle, or done for more than a day. */
function isLeftOver(agent: SidebarAgent, nowMs: number): boolean {
  if (!agent.withoutTab || isPinned(agent)) return false;
  return agent.state === "idle" || (agent.state === "done" && nowMs - agent.since > DAY_MS);
}

function familyOf(
  agent: SidebarAgent,
  options: SidebarAgentsOptions,
  withPlace: boolean,
): SidebarAgentFamily {
  return {
    row: agentRow(agent, options, withPlace),
    helpers: agent.helpers.map((helper) =>
      Object.assign(agentRow(helper, options, false), {
        level: 3 as const,
        quiet: true,
        extra: "",
      }),
    ),
  };
}

/** The groups of `Agents`: Pinned, by what needs you first or by place, then what is left over. */
export function buildAgentGroups(
  agents: readonly SidebarAgent[],
  options: SidebarAgentsOptions,
): readonly SidebarAgentGroup[] {
  const group = (
    key: string,
    label: string,
    members: readonly SidebarAgent[],
    state: SidebarRowState | null = null,
  ): readonly SidebarAgentGroup[] => {
    const stays = key === `group:${state}` && state !== "snoozed";
    if (members.length === 0 && !stays) return [];
    const withPlace =
      options.sort === "need" || key === "group:pinned" || key === WITHOUT_TAB_GROUP;
    return [
      {
        key,
        label,
        state,
        count: members.length,
        members: members.map((agent) => agent.target),
        tail: tailOf(members),
        families: members.map((agent) => familyOf(agent, options, withPlace)),
      },
    ];
  };

  if (agents.length === 0) return [];
  const leftOver = agents.filter((agent) => isLeftOver(agent, options.nowMs));
  const loose = agents.filter((agent) => !isPinned(agent) && !leftOver.includes(agent));
  const places = new Map(loose.map(({ place }) => [place.key, place.name]));
  return [
    ...group("group:pinned", "Pinned", agents.filter(isPinned)),
    ...(options.sort === "need"
      ? STATE_GROUPS.flatMap(([state, label]) =>
          group(
            `group:${state}`,
            label,
            loose.filter((agent) => agent.state === state),
            state,
          ),
        )
      : [...places].flatMap(([key, name]) =>
          group(
            `group:${key}`,
            name,
            loose.filter((agent) => agent.place.key === key),
          ),
        )),
    ...group(WITHOUT_TAB_GROUP, "Without a tab", leftOver, "idle"),
  ];
}
