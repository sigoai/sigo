import { expect, it } from "vitest";

import { awayNote, matchAt, searchHits, type SearchItem } from "./search-items.ts";

const item = (name: string, state?: SearchItem["state"]): SearchItem => ({
  key: name,
  name,
  where: "",
  mark: { kind: "setting" },
  state,
  off: false,
  open: () => undefined,
});

it("finds the start of a word, also after a dash, and not the middle of one", () => {
  expect(matchAt("SIGO-13 wrap-up", "s")).toBe(0);
  expect(matchAt("Computer slowdown check", "s")).toBe(9);
  expect(matchAt("service-api", "api")).toBe(8);
  expect(matchAt("Metrics", "s")).toBe(-1);
  // The first `s` is inside a word, the second one starts one.
  expect(matchAt("Text size", "s")).toBe(5);
});

it("finds words in text that has no spaces", () => {
  expect(matchAt("\u4fee\u590d\u767b\u5f55", "\u767b\u5f55")).toBe(2);
});

it("puts names that start with the query first, and what needs the person before the rest", () => {
  const hits = searchHits(
    [
      item("Audit terminal shortcuts"),
      item("Computer slowdown check", "needs"),
      item("Sentry on-call", "working"),
      item("SIGO-13 wrap-up", "needs"),
      item("edgex-web"),
    ],
    " s ",
  );
  expect(hits.map(({ item: { name } }) => name)).toEqual([
    "SIGO-13 wrap-up",
    "Sentry on-call",
    "Computer slowdown check",
    "Audit terminal shortcuts",
  ]);
  expect(searchHits([item("sigo")], "  ")).toEqual([]);
});

it("names the computer that is away, or says how many are", () => {
  expect(awayNote([])).toBeUndefined();
  expect(awayNote(["vps-tokyo"])).toBe("vps-tokyo is offline, so its newest work may be missing.");
  expect(awayNote(["a", "b"])).toBe(
    "2 computers are offline, so their newest work may be missing.",
  );
});
