/** One emoji with the words that find it. */
export interface EmojiEntry {
  readonly emoji: string;
  readonly name: string;
  /** Lower case, without the name. */
  readonly keywords: readonly string[];
}

export interface EmojiGroup {
  readonly name: string;
  readonly entries: readonly EmojiEntry[];
}

/** Newer ones are empty boxes on systems that are a few years old. */
const NEWEST_EMOJI_VERSION = 15.1;

/** The whole list, in the order and the groups of Unicode. It is large, so it comes when somebody asks for it. */
export async function loadEmojiGroups(): Promise<readonly EmojiGroup[]> {
  const [{ default: groups }, { default: keywords }] = await Promise.all([
    import("unicode-emoji-json/data-by-group.json"),
    import("emojilib"),
  ]);
  const byEmoji: Readonly<Record<string, readonly string[]>> = keywords;
  return groups.map(({ name, emojis }) => ({
    name,
    entries: emojis
      .filter((entry) => Number(entry.emoji_version) <= NEWEST_EMOJI_VERSION)
      .map((entry) => ({
        emoji: entry.emoji,
        name: entry.name,
        keywords: (byEmoji[entry.emoji] ?? []).map((word) => word.toLowerCase()),
      })),
  }));
}

function rank({ name, keywords }: EmojiEntry, query: string, words: readonly string[]): number {
  const called = name.toLowerCase();
  if (called === query) return 0;
  if (called.startsWith(query)) return 1;
  const startsOneOf = (candidates: readonly string[]) =>
    words.every((word) => candidates.some((candidate) => candidate.startsWith(word)));
  const nameWords = called.split(/[^\p{L}\p{N}]+/u);
  if (startsOneOf(nameWords)) return 2;
  return startsOneOf([...nameWords, ...keywords.flatMap((word) => [word, ...word.split("_")])])
    ? 3
    : 4;
}

/** The emoji whose words start with all that was typed, those with it in their name first. */
export function searchEmoji(groups: readonly EmojiGroup[], typed: string): readonly EmojiEntry[] {
  const query = typed.trim().toLowerCase();
  const words = query.split(/\s+/);
  const found: EmojiEntry[][] = [[], [], [], []];
  for (const { entries } of groups)
    for (const entry of entries) found[rank(entry, query, words)]?.push(entry);
  return found.flat();
}
