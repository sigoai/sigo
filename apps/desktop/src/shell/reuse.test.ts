import { expect, test } from "nsh/test";

import { reuse } from "./reuse.ts";

const row = (key: string, name: string) => ({ key, name, icon: { color: "teal" } });

test("reuse: equal data is the same object, so nothing that reads it runs again", () => {
  const before = [row("a", "one"), row("b", "two")];
  expect(reuse(before, [row("a", "one"), row("b", "two")]) === before).toBe(true);
});

test("reuse: only the changed row is new, wherever its row went", () => {
  const before = [row("a", "one"), row("b", "two"), row("c", "three")];
  const after = reuse(before, [row("c", "three"), row("a", "1"), row("b", "two")]);
  expect(after.map((one) => one.name)).toEqual(["three", "1", "two"]);
  expect(after[0] === before[2]).toBe(true);
  expect(after[1] === before[0]).toBe(false);
  expect(after[1]?.icon === before[0]?.icon).toBe(true);
  expect(after[2] === before[1]).toBe(true);
});

test("reuse: a part that went away or changed its kind is not kept", () => {
  const before: Record<string, unknown> = { a: 1, b: undefined };
  expect(reuse(before, { a: 1 }) === before).toBe(false);
  expect(reuse({ list: [1] }, { list: { 0: 1 } })).toEqual({ list: { 0: 1 } });
  expect(reuse(null, { a: 1 })).toEqual({ a: 1 });
  expect(reuse([1, 2], [1])).toEqual([1]);
});
