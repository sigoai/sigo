/** The shared model of Agents in the Desktop and Web sidebars. */
export type AgentMarkState = "needs" | "working" | "done" | "idle";
export type AgentState = AgentMarkState | "snoozed";
export type AgentSort = "need" | "space";

export const AGENT_STATE_WORDS: Readonly<Record<AgentMarkState, string>> = {
  needs: "Needs you",
  working: "Working",
  done: "Done",
  idle: "Idle",
};

/** The core's state as the mark that stands for it. */
export function agentMarkState(state: string | null | undefined): AgentMarkState | null {
  switch (state) {
    case "Needs you":
    case "Error":
      return "needs";
    case "In progress":
      return "working";
    case "Done":
      return "done";
    case "Idle":
      return "idle";
    default:
      return null;
  }
}

/** A helper asks for its agent. Only an idle agent works while a helper works (decision 0270). */
export function agentState({
  state,
  helpers,
  waits,
  off,
}: {
  readonly state: AgentState;
  readonly helpers: readonly { readonly state: AgentState }[];
  readonly waits: boolean;
  readonly off: boolean;
}): AgentState {
  if (waits || helpers.some((helper) => helper.state === "needs")) return "needs";
  if (off) return "idle";
  if (state === "idle" && helpers.some((helper) => helper.state === "working")) return "working";
  return state;
}

/** The order and words of the section (decisions 0231 and 0254). */
const STATE_GROUPS: readonly (readonly [AgentState, string])[] = [
  ["needs", AGENT_STATE_WORDS.needs],
  ["done", AGENT_STATE_WORDS.done],
  ["working", AGENT_STATE_WORDS.working],
  ["snoozed", "Snoozed"],
  ["idle", AGENT_STATE_WORDS.idle],
];

/** Each client supplies its agents in the order of their places, with helpers already attached. */
export interface AgentMember<T> {
  readonly key: string;
  readonly state: AgentState;
  readonly place: { readonly key: string; readonly name: string };
  readonly since: number;
  readonly pinned: boolean;
  readonly withoutTab: boolean;
  readonly helpers: readonly T[];
}

export interface AgentGroupOptions {
  readonly sort: AgentSort;
  readonly nowMs: number;
}

export interface AgentTail {
  readonly needs: number;
  readonly working: number;
}

export interface AgentFamily<T> {
  readonly row: T;
  readonly helpers: readonly T[];
}

export interface AgentFolds {
  readonly unfolded: ReadonlySet<string>;
  readonly folded: ReadonlySet<string>;
}

export function setAgentFold(folds: AgentFolds, key: string, open: boolean): AgentFolds {
  const unfolded = new Set(folds.unfolded);
  const folded = new Set(folds.folded);
  if (open) {
    unfolded.add(key);
    folded.delete(key);
  } else {
    folded.add(key);
    unfolded.delete(key);
  }
  return { unfolded, folded };
}

function isOpen(folds: AgentFolds, key: string, byDefault: boolean): boolean {
  return (byDefault || folds.unfolded.has(key)) && !folds.folded.has(key);
}

/** Only Idle and Without a tab start folded (decision 0231). */
export function isGroupOpen(
  { key, state }: Pick<AgentGroup<unknown>, "key" | "state">,
  folds: AgentFolds,
): boolean {
  return isOpen(folds, key, state !== "idle");
}

/** The visible rows of an open group. Helpers start open (decision 0270). */
export function groupRows<T extends { readonly key: string }>(
  { families }: { readonly families: readonly AgentFamily<T>[] },
  folds: AgentFolds,
): readonly (T & { readonly expanded: boolean | null })[] {
  return families.flatMap(({ row, helpers }) => {
    if (helpers.length === 0) return [{ ...row, expanded: null }];
    const expanded = isOpen(folds, row.key, true);
    return [
      { ...row, expanded },
      ...(expanded ? helpers.map((helper) => Object.assign({}, helper, { expanded: null })) : []),
    ];
  });
}

export interface AgentGroup<T, Target = T> {
  readonly key: string;
  readonly label: string;
  /** Pinned and places have no state. */
  readonly state: AgentState | null;
  readonly count: number;
  readonly members: readonly Target[];
  readonly families: readonly AgentFamily<T>[];
  readonly tail: AgentTail | null;
  readonly withPlace: boolean;
}

export const WITHOUT_TAB_GROUP: string = "group:without-tab";
const DAY_MS = 86_400_000;

export const AGENTS_LABEL: string = "Agents";
export const NO_AGENTS_LABEL: string = "Whoever works in your Spaces.";
export const GROUP_BY: string = "Group by";
export const GROUP_BY_LABELS: Readonly<Record<AgentSort, string>> = {
  need: "State",
  space: "Space",
};

export function helperFoldLabel(expanded: boolean): string {
  return expanded ? "Hide helpers" : "Show helpers";
}

/** What a folded level says, or nothing: "2 need you, 1 working". */
export function foldTailLabel(needs: number, working: number): string {
  return [
    needs > 0 ? `${needs} ${needs === 1 ? "needs" : "need"} you` : "",
    working > 0 ? `${working} working` : "",
  ]
    .filter(Boolean)
    .join(", ");
}

/** The section counts agents once, without their helpers or those left over (decision 0184). */
export function agentSection(
  groups: readonly Pick<AgentGroup<unknown>, "key" | "count" | "tail">[],
  sort: AgentSort,
): { readonly count: number; readonly note: string; readonly groupByLabel: string } {
  let count = 0;
  let needs = 0;
  for (const group of groups) {
    if (group.key === WITHOUT_TAB_GROUP) continue;
    count += group.count;
    if (sort === "space") needs += group.tail?.needs ?? 0;
  }
  return {
    count,
    note: foldTailLabel(needs, 0),
    groupByLabel: `${GROUP_BY}: ${GROUP_BY_LABELS[sort]}`,
  };
}

/** Unix milliseconds of a timestamp that may be in seconds. */
export function toUnixMs(time: number): number {
  return time < 10_000_000_000 ? time * 1000 : time;
}

/** A state change in Unix seconds or milliseconds, as shown beside its agent. */
export function formatRelativeTime(since: number, nowMs: number): string {
  if (!Number.isFinite(since) || since <= 0) return "";
  const mins = Math.floor(Math.max(0, nowMs - toUnixMs(since)) / 60_000);
  if (mins < 1) return "Now";
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

/** What a folded level hides. */
export function tailOf(agents: readonly { readonly state: AgentState }[]): AgentTail | null {
  const needs = agents.filter((agent) => agent.state === "needs").length;
  const working = agents.filter((agent) => agent.state === "working").length;
  return needs + working > 0 ? { needs, working } : null;
}

/** Ties keep the order of the places (decision 0271). */
function newestFirst<T extends { readonly since: number }>(agents: readonly T[]): readonly T[] {
  return agents.toSorted((a, b) => toUnixMs(b.since) - toUnixMs(a.since));
}

/** Pinned, by state or by place, then what is left over from closed tabs. */
export function buildAgentGroups<T extends AgentMember<T>>(
  agents: readonly T[],
  { sort, nowMs }: AgentGroupOptions,
): readonly AgentGroup<T>[] {
  const groups: AgentGroup<T>[] = [];
  const add = (
    key: string,
    label: string,
    members: readonly T[],
    state: AgentState | null = null,
  ) => {
    if (members.length === 0) return;
    groups.push({
      key,
      label,
      state,
      count: members.length,
      members,
      families: members.map((row) => ({ row, helpers: row.helpers })),
      tail: tailOf(members),
      withPlace: sort === "need" || key === "group:pinned" || key === WITHOUT_TAB_GROUP,
    });
  };

  const pinned: T[] = [];
  const loose: T[] = [];
  const leftOver: T[] = [];
  for (const agent of agents) {
    const old = agent.state === "done" && nowMs - agent.since > DAY_MS;
    if (agent.pinned) pinned.push(agent);
    else if (agent.withoutTab && (agent.state === "idle" || old)) leftOver.push(agent);
    else loose.push(agent);
  }
  add("group:pinned", "Pinned", pinned);
  if (sort === "need") {
    for (const [state, label] of STATE_GROUPS) {
      const members = loose.filter((agent) => agent.state === state);
      add(`group:${state}`, label, newestFirst(members), state);
    }
  } else {
    const places = new Map(loose.map(({ place }) => [place.key, place.name]));
    for (const [key, name] of places) {
      add(
        `group:${key}`,
        name,
        loose.filter((agent) => agent.place.key === key),
      );
    }
  }
  add(WITHOUT_TAB_GROUP, "Without a tab", newestFirst(leftOver), "idle");
  return groups;
}
