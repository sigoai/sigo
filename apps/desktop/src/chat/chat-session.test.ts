import { expect, test } from "nsh/test";

import { type KeptRows, takeRows } from "./chat-session.ts";
import { reply } from "./fixtures/chat-samples.ts";

/** What the native side has: its rows by revision, and the revisions it was asked to write out. */
function native(rows: readonly (readonly [number, string, string])[]) {
  const sent: number[] = [];
  const read = (since: number) => {
    const changed = rows.filter(([revision]) => revision > since);
    sent.push(...changed.map(([revision]) => revision));
    return {
      revisions: rows.map(([revision]) => revision),
      // A new object each time, as every value from the native side is.
      changed: changed.map(([, id, text]) => reply(id, text)),
    } as ReturnType<Parameters<typeof takeRows>[1]>;
  };
  return { read, sent };
}

const NONE: KeptRows = { revisions: [], rows: [] };

test("an update brings only the row that changed, and the others stay the same objects", () => {
  const first = takeRows(
    NONE,
    native([
      [1, "a", "A"],
      [2, "b", "B"],
    ]).read,
  );
  const { read, sent } = native([
    [1, "a", "A"],
    [3, "b", "B, longer"],
    [4, "c", "C"],
  ]);
  const next = takeRows(first, read);
  expect(sent).toEqual([3, 4]);
  expect(next.rows.map(({ id }) => id)).toEqual(["a", "b", "c"]);
  expect(next.rows[0] === first.rows[0]).toBe(true);
  expect(next.rows[1]).toEqual(reply("b", "B, longer"));
});

test("older rows stand first although they came last, and rows that left are gone", () => {
  const first = takeRows(
    NONE,
    native([
      [5, "c", "C"],
      [6, "d", "D"],
    ]).read,
  );
  const { read, sent } = native([
    [8, "a", "A"],
    [7, "b", "B"],
    [5, "c", "C"],
  ]);
  const next = takeRows(first, read);
  expect(sent).toEqual([8, 7]);
  expect(next.rows[2] === first.rows[0]).toBe(true);
  expect(next.rows.map(({ id }) => id)).toEqual(["a", "b", "c"]);
});

test("a row that moved is still the same object", () => {
  const first = takeRows(
    NONE,
    native([
      [1, "a", "A"],
      [2, "b", "B"],
    ]).read,
  );
  const next = takeRows(
    first,
    native([
      [2, "b", "B"],
      [1, "a", "A"],
    ]).read,
  );
  expect(next.rows[0] === first.rows[1] && next.rows[1] === first.rows[0]).toBe(true);
});
