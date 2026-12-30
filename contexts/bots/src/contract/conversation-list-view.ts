import type { BotConversationSummary } from "./conversation-list-schemas.ts";

/** What stands for `New conversation` where the ID of a conversation would stand, as in an address. */
export const NEW_BOT_CONVERSATION = "new";

/**
 * What stands there for the conversation in which something waits longest for the owner. The row of
 * a Bot knows only how much waits, so the page finds the conversation and names it in its address.
 */
export const WAITING_BOT_CONVERSATION = "waiting";

/**
 * The one thing at the end of a row that matters more than the time of its last message
 * (design decision 0238): a card waits there, the Bot answers there, or it answered and the
 * conversation was not opened since.
 */
export type BotConversationMark = "needs" | "working" | "unread";

export interface BotConversationRow {
  readonly id: string;
  readonly main: boolean;
  /** `Main conversation`, or the title that the list gives a Side conversation. */
  readonly name: string;
  /** How its newest message begins. */
  readonly preview: string;
  readonly lastActivityAt: number;
  readonly mark: BotConversationMark | undefined;
  /** It stands in the place of the conversation now. */
  readonly open: boolean;
}

export interface BotConversationListView {
  /** Main, then the Side conversations by their last message. */
  readonly rows: readonly BotConversationRow[];
  /** The archived ones, folded at the end of the list. */
  readonly archived: readonly BotConversationRow[];
  /** How many listed conversations other than the open one were answered and not opened since. */
  readonly notRead: number;
}

const DAY = 86_400_000;
const DATE = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });

/** `now`, `26m`, `2h`, `1d`, and from a week on the day: `Dec 18`. */
export function conversationTime(at: number, now: number): string {
  const ago = Math.max(0, now - at);
  if (ago < 60_000) return "now";
  if (ago < 3_600_000) return `${Math.floor(ago / 60_000)}m`;
  if (ago < DAY) return `${Math.floor(ago / 3_600_000)}h`;
  if (ago < 7 * DAY) return `${Math.floor(ago / DAY)}d`;
  return DATE.format(at);
}

const MARK_NAMES = { needs: "Needs you", working: "Working", unread: "Not read" } as const;

/** What a screen reader hears for a row: its name, how its newest message begins, and its one mark. */
export function conversationRowLabel(
  { name, preview, mark }: BotConversationRow,
  archived: boolean,
): string {
  const state = mark ? MARK_NAMES[mark] : archived ? "Archived" : undefined;
  return [name, preview, state].filter(Boolean).join(". ");
}

/** The list of a Bot's conversations as Bot home shows it. `list` is in the order of the list. */
export function botConversationListView(
  list: readonly BotConversationSummary[],
  state: {
    /** The conversation that is open, Main when no other is. */
    readonly openId: string | undefined;
    /** The conversations in which something waits for the owner. */
    readonly waiting: ReadonlySet<string>;
    /** The conversations in which the Bot answers now. */
    readonly working: ReadonlySet<string>;
  },
): BotConversationListView {
  const row = (summary: BotConversationSummary): BotConversationRow => {
    const open = summary.id === state.openId;
    let mark: BotConversationMark | undefined;
    if (state.waiting.has(summary.id)) mark = "needs";
    else if (state.working.has(summary.id)) mark = "working";
    else if (summary.unread && !open) mark = "unread";
    return {
      id: summary.id,
      main: summary.scope === "main",
      name: summary.scope === "main" ? "Main conversation" : summary.title,
      preview: summary.lastMessagePreview,
      lastActivityAt: summary.lastActivityAt,
      mark,
      open,
    };
  };
  const rows = list.filter(({ archivedAt }) => archivedAt === null).map(row);
  return {
    rows,
    archived: list.filter(({ archivedAt }) => archivedAt !== null).map(row),
    notRead: list.filter(
      ({ id, unread, archivedAt }) => unread && archivedAt === null && id !== state.openId,
    ).length,
  };
}

/** Which conversation stands in the place of the conversation, as an address or a press asked. */
export type OpenBotConversation =
  | { readonly kind: "main"; readonly id: string }
  /** `New conversation` was pressed, and nothing is stored until its first message. */
  | { readonly kind: "new" }
  /** `summary` is missing only between the first message and the list that names its conversation. */
  | {
      readonly kind: "side";
      readonly id: string;
      readonly summary: BotConversationSummary | undefined;
    }
  /** Nothing says yet whether the conversation exists, or which one waits. */
  | { readonly kind: "unknown"; readonly id: string }
  /** The list has no such conversation. */
  | { readonly kind: "gone"; readonly id: string };

export function openBotConversation(
  requested: string | undefined,
  known: {
    /** Missing until the Bot is here, which names it. */
    readonly mainId: string | undefined;
    readonly list: readonly BotConversationSummary[];
    /** Whether this client holds messages of the requested conversation. */
    readonly held: boolean;
  },
): OpenBotConversation | undefined {
  const { mainId, list, held } = known;
  if (requested === undefined || requested === mainId)
    return mainId === undefined ? undefined : { kind: "main", id: mainId };
  if (requested === NEW_BOT_CONVERSATION) return { kind: "new" };
  if (mainId === undefined || requested === WAITING_BOT_CONVERSATION)
    return { kind: "unknown", id: requested };
  const summary = list.find(({ id, scope }) => id === requested && scope === "side");
  if (summary || held) return { kind: "side", id: requested, summary };
  return { kind: list.length ? "gone" : "unknown", id: requested };
}
