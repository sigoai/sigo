import { toChatEntries, type ChatEntry } from "@sigo/conversations/headless";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { ChatMessageList } from "./chat-thread-list.tsx";

const VIEWPORT = 300;
const observers = new Set<() => void>();
let height = 1000;

beforeEach(() => {
  height = 1000;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      readonly #notify: () => void;
      constructor(notify: () => void) {
        this.#notify = notify;
      }
      observe() {
        observers.add(this.#notify);
      }
      unobserve() {}
      disconnect() {
        observers.delete(this.#notify);
      }
    },
  );
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(VIEWPORT);
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(() => height);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const reply = (id: string, text = id): ChatEntry => ({ kind: "user", id, text });

function show(entries: readonly ChatEntry[]) {
  const view = render(<ChatMessageList entries={entries} />);
  return {
    list: screen.getByRole("region", { name: "Conversation" }),
    update: (next: readonly ChatEntry[]) => view.rerender(<ChatMessageList entries={next} />),
  };
}

/** The content got taller or shorter without a render, as when code gets its colours or an image loads. */
function resizeTo(next: number) {
  height = next;
  act(() => {
    for (const notify of observers) notify();
  });
}

test("at the bottom, a reply that grows in place stays in view", () => {
  const { list, update } = show([reply("a", "One")]);
  height = 1200;
  update([reply("a", "One, and more")]);
  expect(list.scrollTop).toBe(1200);
});

test("at the bottom, content that gets taller after it was drawn stays in view", () => {
  const { list } = show([reply("a")]);
  resizeTo(1400);
  expect(list.scrollTop).toBe(1400);
});

test("a scroll event that arrives after the content grew does not end following", () => {
  const { list, update } = show([reply("a")]);
  list.scrollTop = 700;
  fireEvent.scroll(list);
  height = 1100;
  fireEvent.scroll(list);
  update([reply("a"), reply("b")]);
  expect(list.scrollTop).toBe(1100);
  expect(screen.queryByRole("button", { name: /new message/ })).toBeNull();
});

test("scrolled up, growth below leaves the reading position alone", () => {
  const { list, update } = show([reply("a")]);
  list.scrollTop = 200;
  fireEvent.scroll(list);
  resizeTo(1400);
  update([reply("a", "One, and more"), reply("b")]);
  expect(list.scrollTop).toBe(200);
  expect(screen.getByRole("button", { name: "1 new message" })).toBeVisible();
});

test("earlier messages move the list by their own height only", () => {
  const { list, update } = show([reply("b"), reply("c")]);
  list.scrollTop = 200;
  fireEvent.scroll(list);
  // The last reply gets taller first; that is below the reading position.
  resizeTo(1400);
  height = 1900;
  update([reply("a"), reply("b"), reply("c")]);
  expect(list.scrollTop).toBe(700);
});

const [tools] = toChatEntries([
  {
    id: "c",
    kind: "tool_call",
    toolUseId: "t",
    tool: "command",
    name: "Bash",
    text: "pnpm check",
    at: "2026-12-09T03:00:00.000Z",
  },
  { id: "r", kind: "tool_result", toolUseId: "t", status: "done", text: "Passed", lineCount: 1 },
]) as [ChatEntry];

test("a row opened at the bottom stays where it was clicked", () => {
  const { list } = show([tools]);
  const top = list.scrollTop;
  fireEvent.click(screen.getAllByRole("button", { expanded: false })[0]!);
  resizeTo(1400);
  expect(list.scrollTop).toBe(top);
});

test("a row that opens without leaving the bottom keeps following", () => {
  const { list, update } = show([tools]);
  list.scrollTop = 700;
  fireEvent.scroll(list);
  fireEvent.click(screen.getAllByRole("button", { expanded: false })[0]!);
  resizeTo(1010);
  height = 1200;
  update([tools, reply("b")]);
  expect(list.scrollTop).toBe(1200);
});
