import type { BotAvatarTone } from "@sigo/bots/contract";

// Search (board IOSSearch): terminals, Spaces, Bots and Settings in one list, found by the start of a word in their name.

export type SearchMark =
  | { readonly kind: "agent"; readonly agent: string | null }
  | { readonly kind: "space"; readonly index: number }
  | { readonly kind: "bot"; readonly seed: number; readonly tone: BotAvatarTone }
  | { readonly kind: "explainer" }
  | { readonly kind: "setting" };

export interface SearchItem {
  /** The same after a restart of the app, so that `Recent` finds it again. */
  readonly key: string;
  readonly name: string;
  /** Where it is, or what it is. */
  readonly where: string;
  readonly mark: SearchMark;
  readonly state?: "needs" | "working" | undefined;
  /** Its computer cannot be reached. */
  readonly off: boolean;
  readonly open: () => void;
}

export interface SearchHit {
  readonly item: SearchItem;
  /** Where the letters that matched begin. */
  readonly at: number;
}

const WORD = /[\p{L}\p{N}]/u;
/** Written without spaces between the words. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;

/** Where a word of the name starts with the query; -1 when none does. */
export function matchAt(name: string, query: string): number {
  const text = name.toLowerCase();
  const asked = query.toLowerCase();
  for (let at = text.indexOf(asked); at >= 0; at = text.indexOf(asked, at + 1)) {
    const before = text[at - 1];
    if (before === undefined || !WORD.test(before) || UNSPACED.test(asked[0] ?? "")) return at;
  }
  return -1;
}

/** A name that starts with the query comes first, and then what needs the person; the rest keeps its order. */
export function searchHits(items: readonly SearchItem[], query: string): readonly SearchHit[] {
  const asked = query.trim();
  if (asked === "") return [];
  const rank = ({ item, at }: SearchHit) => (at === 0 ? 0 : 2) + (item.state === "needs" ? 0 : 1);
  return items
    .map((item): SearchHit => ({ item, at: matchAt(item.name, asked) }))
    .filter(({ at }) => at >= 0)
    .toSorted((a, b) => rank(a) - rank(b));
}

/** What the page says about computers that could not be asked. */
export function awayNote(names: readonly string[]): string | undefined {
  if (names.length === 0) return undefined;
  return names.length === 1
    ? `${names[0]} is offline, so its newest work may be missing.`
    : `${names.length} computers are offline, so their newest work may be missing.`;
}
