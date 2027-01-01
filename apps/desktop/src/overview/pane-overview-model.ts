import type { PaneCardSliceVm, PaneOverviewSliceVm } from "sigo-native";

import { AGENT_STATE_WORDS, agentMarkState, type AgentMarkState } from "../ui/StateMark.tsx";

/** The home row first, then the reach of each hand. */
const LETTERS = "ASDFJKLGHQWERTYUIOPZXCVBNM";

export const CARD_WIDTH = 304;
export const CARD_GAP = 12;
export const OVERVIEW_INSET = 40;
const MAX_COLUMNS = 4;

/** What is read when the overview opens and is not stored (decision 0266). */
export interface PaneWords {
  /** What the person last asked the agent. */
  readonly asked?: string;
  /** Where the agent works now, which need not be where its terminal is. */
  readonly branch?: string;
  /** The last line a terminal printed. */
  readonly lastLine?: string;
}

export interface CardWords {
  readonly kind: "question" | "said" | "output";
  readonly text: string;
}

export interface OverviewCard {
  readonly paneId: string;
  readonly kind: "agent" | "terminal" | "file";
  readonly programKey: string | null;
  readonly title: string;
  readonly mark: AgentMarkState | null;
  readonly meta: string;
  readonly words: CardWords | null;
  readonly focused: boolean;
}

export interface CardContext {
  readonly query: string;
  readonly now: number;
  readonly words: ReadonlyMap<string, PaneWords>;
}

/** The letters of `paneIds`. A pane in `held` keeps its own, and a closed one gives its back. */
export function giveLetters(
  held: ReadonlyMap<string, string>,
  paneIds: readonly string[],
): ReadonlyMap<string, string> {
  const kept = new Map<string, string>();
  for (const id of paneIds) {
    const letter = held.get(id);
    if (letter) kept.set(id, letter);
  }
  const taken = new Set(kept.values());
  const free = LETTERS.split("").filter((letter) => !taken.has(letter));
  for (const id of paneIds) {
    if (kept.has(id)) continue;
    const letter = free.shift();
    if (!letter) break;
    kept.set(id, letter);
  }
  return kept;
}

const segments = (path: string) => path.split(/[/\\]/u).filter(Boolean);

function titleOf(pane: PaneCardSliceVm): string {
  if (pane.givenName) return pane.givenName;
  // Every idle shell has the same name, so its folder says more.
  const folder = pane.resting && pane.cwd ? segments(pane.cwd).at(-1) : undefined;
  return folder ?? pane.title;
}

/** `now`, `12m`, `2h`, `3d`. */
function age(since: number, now: number): string {
  const minutes = Math.floor(Math.max(0, now - since) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

const isDefaultBranch = (branch: string) => branch === "main" || branch === "master";

const termsOf = (query: string) => query.toLowerCase().split(/\s+/u).filter(Boolean);
const holds = (text: string | null | undefined, term: string) =>
  text?.toLowerCase().includes(term) ?? false;

function wordsOf(
  pane: PaneCardSliceVm,
  title: string,
  { asked, lastLine }: PaneWords,
  online: boolean,
  terms: readonly string[],
): CardWords | null {
  if (!pane.program.isAgent) return lastLine ? { kind: "output", text: lastLine } : null;
  const { message } = pane;
  if (online && message && agentMarkState(pane.program.agentState) === "needs") {
    return { kind: "question", text: message };
  }
  const foundInMessage = terms.some((term) => holds(message, term) && !holds(asked, term));
  // An agent that has not named its work goes by the first thing it was asked.
  const saidByTitle = asked === title;
  if (asked && !(message && (foundInMessage || saidByTitle)))
    return { kind: "said", text: `You: ${asked}` };
  return message ? { kind: "said", text: message } : null;
}

function metaOf(
  pane: PaneCardSliceVm,
  lead: PaneCardSliceVm,
  online: boolean,
  branch: string,
  { now }: CardContext,
  terms: readonly string[],
): string {
  if (pane.filePath) return segments(pane.filePath).slice(-3, -1).join("/");
  const foundInBranch = terms.some((term) => holds(branch, term));
  if (!pane.program.isAgent && pane !== lead && !foundInBranch) return `With ${titleOf(lead)}`;
  if (!online) return "Offline";
  const state = agentMarkState(pane.program.agentState);
  return [
    pane.program.agentState === "Error" ? "Error" : state && AGENT_STATE_WORDS[state],
    state && pane.since ? age(pane.since, now) : "",
    // No branch means the default one, so each card says its own.
    isDefaultBranch(branch) && !foundInBranch ? "" : branch,
    pane.focused ? "Open now" : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

/** The cards of the panes that `query` finds, in the order of the tabs. */
export function overviewCards(
  overview: PaneOverviewSliceVm,
  context: CardContext,
): readonly OverviewCard[] {
  const terms = termsOf(context.query);
  const leads = new Map<string, PaneCardSliceVm>();
  return overview.panes.flatMap((pane): readonly OverviewCard[] => {
    const lead = leads.get(pane.tabId) ?? pane;
    leads.set(pane.tabId, lead);
    const read = context.words.get(pane.paneId) ?? {};
    const title = titleOf(pane);
    const branch = read.branch ?? pane.branch ?? "";
    const searched = [title, branch, pane.filePath, pane.message, read.asked, read.lastLine];
    if (!terms.every((term) => searched.some((text) => holds(text, term)))) return [];
    const mark = agentMarkState(pane.program.agentState);
    return [
      {
        paneId: pane.paneId,
        kind: pane.filePath ? "file" : pane.program.isAgent ? "agent" : "terminal",
        programKey: pane.program.programKey ?? null,
        title,
        mark: overview.online && mark !== "idle" ? mark : null,
        meta: metaOf(pane, lead, overview.online, branch, context, terms),
        words: wordsOf(pane, title, read, overview.online, terms),
        focused: pane.focused,
      },
    ];
  });
}

/** The part of `text` that the search found, for the highlight. */
export function splitHit(text: string, query: string): readonly [string, string, string] {
  for (const term of termsOf(query)) {
    const at = text.toLowerCase().indexOf(term);
    if (at >= 0)
      return [text.slice(0, at), text.slice(at, at + term.length), text.slice(at + term.length)];
  }
  return [text, "", ""];
}

/** The pane used before this one, else the first that is not in front already. */
export function firstChoice(
  cards: readonly OverviewCard[],
  previousPaneId: string | null,
): string | null {
  const elsewhere = cards.filter(({ focused }) => !focused);
  const chosen = elsewhere.find(({ paneId }) => paneId === previousPaneId) ?? elsewhere[0];
  return (chosen ?? cards[0])?.paneId ?? null;
}

export type Direction = "left" | "right" | "up" | "down";

/** The card that an arrow goes to from `index`, in rows of `columns`. It stops at the edges. */
export function moveChoice(
  index: number,
  direction: Direction,
  columns: number,
  count: number,
): number {
  const last = count - 1;
  switch (direction) {
    case "left":
      return Math.max(0, index - 1);
    case "right":
      return Math.min(last, index + 1);
    case "up":
      return index < columns ? index : index - columns;
    case "down": {
      const lastRow = Math.floor(last / columns);
      return Math.floor(index / columns) === lastRow ? index : Math.min(last, index + columns);
    }
  }
}

export function columnsFor(width: number, count: number): number {
  const room = width - 2 * OVERVIEW_INSET + CARD_GAP;
  const fitting = Math.floor(room / (CARD_WIDTH + CARD_GAP));
  return Math.max(1, Math.min(MAX_COLUMNS, fitting, count));
}
