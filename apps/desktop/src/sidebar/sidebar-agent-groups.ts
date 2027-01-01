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
import { formatRelativeTime, toUnixMs } from "./spaces-model.ts";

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

/** An agent and the ones that work for it, which show below it until a person folds them. */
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

/** What waits for a person comes first (decision 0231). */
const STATE_GROUPS: readonly (readonly [SidebarRowState, string])[] = [
  ["needs", AGENT_STATE_WORDS.needs],
  ["done", AGENT_STATE_WORDS.done],
  ["working", AGENT_STATE_WORDS.working],
  ["snoozed", "Snoozed"],
  ["idle", AGENT_STATE_WORDS.idle],
];

/** Idle starts folded. Only a person changes that, never what is in front (decision 0231). */
export function isGroupOpen({ key, state }: SidebarAgentGroup, folds: SidebarFolds): boolean {
  return isOpen(folds, key, state !== "idle");
}

/** The rows of an open group. Helpers show until a person folds them (decision 0270). */
export function groupRows(
  { families }: SidebarAgentGroup,
  folds: SidebarFolds,
): readonly SidebarRow[] {
  return families.flatMap(({ row, helpers }) => {
    if (helpers.length === 0) return [row];
    const expanded = isOpen(folds, row.key, true);
    return [{ ...row, expanded }, ...(expanded ? helpers : [])];
  });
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
    lead: withPlace ? place.name : "",
    bot: place.bot,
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

/** The one that changed last comes first. Equal ones stay in the order of their places. */
function newestFirst(agents: readonly SidebarAgent[]): readonly SidebarAgent[] {
  return agents.toSorted((a, b) => toUnixMs(b.since) - toUnixMs(a.since));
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

/**
 * The groups of `Agents` that hold an agent (decision 0254): Pinned, by what needs you first or by
 * place, then what is left over.
 */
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
    if (members.length === 0) return [];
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
            newestFirst(loose.filter((agent) => agent.state === state)),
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
    ...group(WITHOUT_TAB_GROUP, "Without a tab", newestFirst(leftOver), "idle"),
  ];
}
