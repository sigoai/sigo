import { expect, test } from "nsh/test";

import { FIXTURE_NOW, makeAgent, makeCard, makeOverview } from "./pane-fixtures.ts";
import {
  columnsFor,
  firstChoice,
  giveLetters,
  moveChoice,
  overviewCards,
  type PaneWords,
} from "./pane-overview-model.ts";

const cards = (query = "", words: Record<string, PaneWords> = {}, over = {}) =>
  overviewCards(makeOverview(over), {
    query,
    now: FIXTURE_NOW,
    words: new Map(Object.entries(words)),
  });
const card = (id: string, ...rest: Parameters<typeof cards>) =>
  cards(...rest).find(({ paneId }) => paneId === id)!;

test("the home row is given out first, and a pane keeps its letter until it closes", () => {
  const first = giveLetters(new Map(), ["a", "b", "c"]);
  expect([...first]).toEqual([
    ["a", "A"],
    ["b", "S"],
    ["c", "D"],
  ]);
  // One closed and two opened, one of them before the others.
  const next = giveLetters(first, ["new", "b", "c", "last"]);
  expect([next.get("b"), next.get("c")]).toEqual(["S", "D"]);
  expect([next.get("new"), next.get("last")]).toEqual(["A", "F"]);
});

test("past 26 panes there is no letter", () => {
  const ids = Array.from({ length: 28 }, (_, index) => `p${index}`);
  const letters = giveLetters(new Map(), ids);
  expect(new Set(letters.values()).size).toBe(26);
  expect(letters.has("p25")).toBe(true);
  expect(letters.has("p26")).toBe(false);
});

test("a card goes by the name a person gave, a prompt by its folder, a file by its name", () => {
  expect(cards().map(({ title }) => title)).toEqual([
    "SIGO-13 wrap-up",
    "relay",
    "pnpm dev:web",
    "Audit terminal shortcuts",
    "Trim the desktop bundle",
    "bundle-sizes.md",
  ]);
  const panes = [makeCard("p1", "t1", { resting: true, givenName: "Logs" })];
  expect(card("p1", "", {}, { panes }).title).toBe("Logs");
});

test("the second line says the state, the time and a branch that tells something", () => {
  expect(cards().map(({ meta }) => meta)).toEqual([
    "Needs you · 12m · fix/relay · Open now",
    "With SIGO-13 wrap-up",
    "With SIGO-13 wrap-up",
    // main says nothing.
    "Done · 1h",
    "Idle · 2h · perf/bundle",
    "docs/research",
  ]);
});

test("two agents of a tab both say their branch", () => {
  const panes = [
    makeAgent("p1", "t1", "One", "Idle", { branch: "fix/relay" }),
    makeAgent("p2", "t1", "Two", "Idle", { branch: "fix/relay" }),
  ];
  expect(card("p2", "", {}, { panes }).meta).toBe("Idle \u00b7 12m \u00b7 fix/relay");
});

test("an agent that went to a worktree has the branch of it, and the search finds that one", () => {
  const words = { p4: { branch: "feat/pane-overview" }, p5: { branch: "main" } };
  expect(card("p4", "", words).meta).toBe("Done \u00b7 1h \u00b7 feat/pane-overview");
  expect(card("p5", "", words).meta).toBe("Idle \u00b7 2h");
  expect(cards("pane-over", words).map(({ paneId }) => paneId)).toEqual(["p4"]);
});

test("an agent shows its question, else what the person asked it, else what it said", () => {
  const words = {
    p1: { asked: "Wrap it up" },
    p4: { asked: "Go through all shortcuts" },
    p3: { lastLine: "hmr update /src/reply.tsx" },
  };
  expect(card("p1", "", words).words).toEqual({
    kind: "question",
    text: "Mark the Android items as unverified?",
  });
  expect(card("p4", "", words).words).toEqual({
    kind: "said",
    text: "You: Go through all shortcuts",
  });
  expect(card("p5", "", words).words).toEqual({ kind: "said", text: "The app is 11 MB smaller." });
  expect(card("p3", "", words).words).toEqual({
    kind: "output",
    text: "hmr update /src/reply.tsx",
  });
  expect(card("p6", "", words).words).toBe(null);
});

test("what the person asked is not said again under the title that says it", () => {
  const words = { p4: { asked: "Audit terminal shortcuts" } };
  expect(card("p4", "", words).words).toEqual({
    kind: "said",
    text: "All 64 shortcuts are checked.",
  });
});

test("an offline computer keeps the last words and says no state", () => {
  const offline = card("p1", "", {}, { online: false });
  expect(offline.meta).toBe("Offline");
  expect(offline.mark).toBe(null);
  expect(offline.words?.kind).toBe("said");
  expect(card("p2", "", {}, { online: false }).meta).toBe("With SIGO-13 wrap-up");
});

test("search finds names, branches and words, and keeps the order", () => {
  const ids = (query: string, words = {}) => cards(query, words).map(({ paneId }) => paneId);
  expect(ids("relay")).toEqual(["p1", "p2", "p3"]);
  expect(ids("SHORTCUTS")).toEqual(["p4"]);
  expect(ids("bundle")).toEqual(["p5", "p6"]);
  // Every word counts, wherever it is.
  expect(ids("done 64")).toEqual([]);
  expect(ids("audit 64")).toEqual(["p4"]);
  expect(ids("invoice")).toEqual([]);
  expect(ids("nothing dead", { p4: { asked: "Which ones do nothing? Is one dead?" } })).toEqual([
    "p4",
  ]);
});

test("a card shows the words in which the search found something", () => {
  const words = { p4: { asked: "Go through them" } };
  expect(card("p4", "checked", words).words?.text).toBe("All 64 shortcuts are checked.");
  expect(card("p4", "through", words).words?.text).toBe("You: Go through them");
});

test("the pane used before this one is chosen, else the first other one", () => {
  const all = cards();
  expect(firstChoice(all, "p4")).toBe("p4");
  // The pane in front is nowhere to go to, and a closed one is gone.
  expect(firstChoice(all, "p1")).toBe("p2");
  expect(firstChoice(all, "closed")).toBe("p2");
  expect(firstChoice(all.slice(0, 1), null)).toBe("p1");
  expect(firstChoice([], null)).toBe(null);
});

test("the arrows follow the rows and stop at the edges", () => {
  // Six cards in rows of four.
  expect(moveChoice(0, "right", 4, 6)).toBe(1);
  expect(moveChoice(3, "right", 4, 6)).toBe(4);
  expect(moveChoice(5, "right", 4, 6)).toBe(5);
  expect(moveChoice(0, "left", 4, 6)).toBe(0);
  expect(moveChoice(1, "down", 4, 6)).toBe(5);
  // The last row is shorter: down goes to its last card.
  expect(moveChoice(3, "down", 4, 6)).toBe(5);
  expect(moveChoice(5, "down", 4, 6)).toBe(5);
  expect(moveChoice(5, "up", 4, 6)).toBe(1);
  expect(moveChoice(2, "up", 4, 6)).toBe(2);
});

test("a wide window has four columns, a narrow one two, and few cards stand in the middle", () => {
  expect(columnsFor(1440, 20)).toBe(4);
  expect(columnsFor(2560, 20)).toBe(4);
  expect(columnsFor(720, 20)).toBe(2);
  expect(columnsFor(640, 20)).toBe(1);
  expect(columnsFor(1440, 3)).toBe(3);
  expect(columnsFor(1440, 0)).toBe(1);
});
