import {
  botConversationListView,
  conversationTime,
  type BotConversationSummary,
} from "@sigo/bots/contract";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { BotConversationsPage } from "./bot-conversations-page.tsx";
import { RevealConversationContext } from "./bot-page-layout.tsx";

const NOW = Date.UTC(2026, 11, 30, 12);
const MINUTE = 60_000;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

function summary(over: Partial<BotConversationSummary> & { id: string }): BotConversationSummary {
  const side = over.id !== "main_1";
  return {
    scope: side ? "side" : "main",
    title: side ? over.id : "",
    titleSource: side ? "first_words" : null,
    lastMessagePreview: "",
    lastMessageSeq: 4,
    readSeq: 4,
    unread: false,
    lastActivityAt: NOW - 9 * MINUTE,
    archivedAt: null,
    ...over,
  };
}

const main = summary({ id: "main_1", lastMessagePreview: "Add an index to the orders table?" });
const refunds = summary({
  id: "side_refunds",
  title: "Refunds after a partial capture",
  lastMessagePreview: "The second capture is the one that fails.",
  lastActivityAt: NOW - 26 * MINUTE,
});
const coupons = summary({
  id: "side_coupons",
  title: "Coupon rounding",
  lastMessagePreview: "Rounded down in both places now.",
  lastActivityAt: NOW - 2 * 60 * MINUTE,
  lastMessageSeq: 9,
  unread: true,
});
const pricing = summary({
  id: "side_pricing",
  title: "Pricing page copy",
  lastMessagePreview: "Reading the page",
  lastActivityAt: NOW - 24 * 60 * MINUTE,
});
const safari = summary({
  id: "side_safari",
  title: "Safari 15 support",
  lastMessagePreview: "I would keep the pay button working there.",
  lastActivityAt: Date.UTC(2026, 11, 9, 12),
  archivedAt: Date.UTC(2026, 11, 10),
});

function show(
  list: readonly BotConversationSummary[],
  state: { openId?: string; waiting?: string[]; working?: string[]; composing?: boolean } = {},
) {
  const onOpen = vi.fn();
  const onNew = vi.fn();
  const reveal = vi.fn();
  render(
    <RevealConversationContext value={reveal}>
      <BotConversationsPage
        botName="Iris"
        view={botConversationListView(list, {
          openId: state.openId,
          waiting: new Set(state.waiting),
          working: new Set(state.working),
        })}
        composing={state.composing ?? false}
        onOpen={onOpen}
        onNew={onNew}
      />
    </RevealConversationContext>,
  );
  return { onOpen, onNew, reveal };
}

const rows = () =>
  [...document.querySelectorAll('[data-slot="bot-conversation-row"]')].map((row) =>
    row.getAttribute("aria-label"),
  );

test("lists Main first and each row says its name, its newest words and its one mark", () => {
  show([main, refunds, coupons, pricing, safari], {
    openId: "side_refunds",
    waiting: ["main_1"],
    working: ["side_pricing"],
  });
  expect(rows()).toEqual([
    "Main conversation. Add an index to the orders table?. Needs you",
    "Refunds after a partial capture. The second capture is the one that fails.",
    "Coupon rounding. Rounded down in both places now.. Not read",
    "Pricing page copy. Reading the page. Working",
  ]);
  const row = (name: RegExp) => screen.getByRole("button", { name });
  // The open one is marked, and shows the time of its last message.
  expect(row(/^Refunds/)).toHaveAttribute("aria-current", "page");
  expect(within(row(/^Refunds/)).getByText("26m")).toBeVisible();
  expect(row(/^Main/)).not.toHaveAttribute("aria-current");
  // A mark stands where the time would.
  const tone = (name: RegExp) =>
    row(name).querySelector('[data-slot="status-dot"]')?.getAttribute("data-tone");
  expect(tone(/^Main/)).toBe("attention");
  expect(tone(/^Coupon/)).toBe("done");
  expect(tone(/^Pricing/)).toBe("active");
  expect(within(row(/^Coupon/)).queryByText("2h")).toBeNull();
  // Not read is a weight on the name too.
  expect(within(row(/^Coupon/)).getByText("Coupon rounding").parentElement).toHaveClass(
    "font-semibold",
  );
  expect(within(row(/^Refunds/)).getByText(/^Refunds/).parentElement).not.toHaveClass(
    "font-semibold",
  );
});

test("a press on a row opens its conversation, and gives the page back where the list lies over it", () => {
  const { onOpen, reveal } = show([main, refunds]);
  fireEvent.click(screen.getByRole("button", { name: /^Refunds/ }));
  expect(onOpen).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: "side_refunds" }));
  expect(reveal).toHaveBeenCalledOnce();
});

test("archived conversations are folded into one line at the end, and can be read", () => {
  show([main, refunds, safari]);
  const fold = screen.getByRole("button", { name: /Archived/ });
  expect(fold).toHaveAttribute("aria-expanded", "false");
  expect(fold).toHaveTextContent("Archived1");
  expect(rows()).toHaveLength(2);
  fireEvent.click(fold);
  expect(fold).toHaveAttribute("aria-expanded", "true");
  expect(rows().at(-1)).toBe(
    "Safari 15 support. I would keep the pay button working there.. Archived",
  );
  expect(screen.getByText("Dec 9")).toBeVisible();
});

test("the fold is open when the conversation on the page is an archived one", () => {
  show([main, safari], { openId: "side_safari" });
  expect(screen.getByRole("button", { name: /^Safari/ })).toHaveAttribute("aria-current", "page");
});

test("with only the Main conversation, one sentence says what another one is for", () => {
  show([main], { openId: "main_1" });
  expect(
    screen.getByText(
      "A new conversation keeps a subject apart. Iris still knows its rules and what it remembers.",
    ),
  ).toBeVisible();
  expect(screen.queryByRole("button", { name: /Archived/ })).toBeNull();
});

test("New conversation is pressed while its empty page is open", () => {
  const { onNew, reveal } = show([main, refunds], { composing: true });
  const button = screen.getByRole("button", { name: "New conversation" });
  expect(button).toHaveAttribute("aria-pressed", "true");
  expect(document.querySelector('[aria-current="page"]')).toBeNull();
  expect(screen.queryByText(/keeps a subject apart/)).toBeNull();
  fireEvent.click(button);
  expect(onNew).toHaveBeenCalledOnce();
  expect(reveal).toHaveBeenCalledOnce();
});

test("the time of a row is short, and a day of the month after a week", () => {
  expect(conversationTime(NOW - 20_000, NOW)).toBe("now");
  expect(conversationTime(NOW - 26 * MINUTE, NOW)).toBe("26m");
  expect(conversationTime(NOW - 2 * 60 * MINUTE, NOW)).toBe("2h");
  expect(conversationTime(NOW - 24 * 60 * MINUTE, NOW)).toBe("1d");
  expect(conversationTime(Date.UTC(2026, 11, 18, 12), NOW)).toBe("Dec 18");
});
