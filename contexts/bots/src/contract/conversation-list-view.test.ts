import { expect, test } from "vitest";

import type { BotConversationSummary } from "./conversation-list-schemas.ts";
import {
  botConversationListView,
  openBotConversation,
  type BotConversationRow,
} from "./conversation-list-view.ts";

const main: BotConversationSummary = {
  id: "bot_iris",
  scope: "main",
  title: "",
  titleSource: null,
  lastMessagePreview: "Add an index to the orders table?",
  lastMessageSeq: 9,
  readSeq: 9,
  unread: false,
  lastActivityAt: 90,
  archivedAt: null,
};

function side(id: string, more: Partial<BotConversationSummary> = {}): BotConversationSummary {
  return {
    id,
    scope: "side",
    title: `About ${id}`,
    titleSource: "first_words",
    lastMessagePreview: `Last of ${id}`,
    lastMessageSeq: 4,
    readSeq: 4,
    unread: false,
    lastActivityAt: 50,
    archivedAt: null,
    ...more,
  };
}

const marks = (rows: readonly BotConversationRow[]) => rows.map(({ id, mark }) => [id, mark]);

test("a row names its conversation and shows the one mark that matters most", () => {
  const list = [
    main,
    side("receipts", { unread: true }),
    side("apple", { unread: true }),
    side("refunds", { unread: true }),
    side("prices"),
    side("safari", { archivedAt: 60, unread: true }),
  ];
  const view = botConversationListView(list, {
    openId: "refunds",
    waiting: new Set(["bot_iris", "apple"]),
    working: new Set(["receipts", "apple"]),
  });
  expect(view.rows[0]).toEqual({
    id: "bot_iris",
    main: true,
    name: "Main conversation",
    preview: "Add an index to the orders table?",
    lastActivityAt: 90,
    mark: "needs",
    open: false,
  });
  expect(view.rows[1]).toMatchObject({ main: false, name: "About receipts", open: false });
  // A card that waits comes before the Bot that answers, and that before what was not read.
  // The open conversation is being read.
  expect(marks(view.rows)).toEqual([
    ["bot_iris", "needs"],
    ["receipts", "working"],
    ["apple", "needs"],
    ["refunds", undefined],
    ["prices", undefined],
  ]);
  expect(view.rows.map(({ open }) => open)).toEqual([false, false, false, true, false]);
  expect(marks(view.archived)).toEqual([["safari", "unread"]]);
  // The word in the title row counts what waits to be read in the list, not under `Archived`.
  expect(view.notRead).toBe(2);
});

test("with no Side conversation open, Main is the open one", () => {
  const view = botConversationListView([{ ...main, unread: true }, side("apple")], {
    openId: "bot_iris",
    waiting: new Set(),
    working: new Set(),
  });
  expect(view.rows.map(({ open, mark }) => [open, mark])).toEqual([
    [true, undefined],
    [false, undefined],
  ]);
  expect(view.notRead).toBe(0);
});

test("an address names Main, a new conversation, or a Side conversation that the list has", () => {
  const list = [main, side("apple")];
  const open = (requested: string | undefined, held = false) =>
    openBotConversation(requested, { mainId: "bot_iris", list, held });
  expect(open(undefined)).toEqual({ kind: "main", id: "bot_iris" });
  expect(open("bot_iris")).toEqual({ kind: "main", id: "bot_iris" });
  expect(open("new")).toEqual({ kind: "new" });
  expect(open("apple")).toEqual({ kind: "side", id: "apple", summary: list[1] });
  // Its first message was just sent from here, and the list has not said so yet.
  expect(open("fresh", true)).toEqual({ kind: "side", id: "fresh", summary: undefined });
  expect(open("deleted")).toEqual({ kind: "gone", id: "deleted" });
  // Until a list is here, nothing says whether the conversation exists.
  expect(openBotConversation("apple", { mainId: "bot_iris", list: [], held: false })).toEqual({
    kind: "unknown",
    id: "apple",
  });
  expect(openBotConversation(undefined, { mainId: "bot_iris", list: [], held: false })).toEqual({
    kind: "main",
    id: "bot_iris",
  });
  // Without the Bot, a named conversation is not taken for its Main conversation.
  const nothing = { mainId: undefined, list: [], held: false };
  expect(openBotConversation("apple", nothing)).toEqual({ kind: "unknown", id: "apple" });
  expect(openBotConversation(undefined, nothing)).toBeUndefined();
  // The page has to find the conversation that waits first.
  expect(open("waiting")).toEqual({ kind: "unknown", id: "waiting" });
});
