import { expect, test } from "vitest";

import { keepPlaces, type ShownItem } from "./shown-items.ts";

interface Value {
  readonly name: string;
  readonly text?: string;
  readonly stays?: boolean;
}

const keep = (shown: readonly ShownItem<Value>[], values: readonly Value[]) =>
  keepPlaces(
    shown,
    values.map((value) => ({ id: value.name, value })),
    (before, after) => before.name === after.name,
    ({ stays }) => stays ?? true,
  );
const names = (items: readonly ShownItem<Value>[]) => items.map(({ value }) => value.name);

test("what is new comes below what the person may be about to press", () => {
  const first = keep([], [{ name: "phone" }]);
  expect(names(keep(first, [{ name: "tablet" }, { name: "phone" }]))).toEqual(["phone", "tablet"]);
});

test("what was decided or expired keeps its place and its last value", () => {
  const first = keep([], [{ name: "tablet", text: "ABCD" }, { name: "phone" }]);
  const later = keep(first, [{ name: "phone" }]);
  expect(later).toMatchObject([
    { value: { name: "tablet", text: "ABCD" }, gone: true },
    { value: { name: "phone" }, gone: false },
  ]);
  expect(keep(later, [{ name: "phone" }])).toBe(later);
});

test("what says nothing about its end leaves", () => {
  const first = keep([], [{ name: "answered", stays: false }, { name: "phone" }]);
  expect(names(keep(first, [{ name: "phone" }]))).toEqual(["phone"]);
});

test("nothing changes without a change, and a changed value stays where it was", () => {
  const first = keep([], [{ name: "a" }, { name: "b" }]);
  expect(keep(first, [{ name: "b" }, { name: "a" }])).toBe(first);
  expect(keep(first, [{ name: "b" }, { name: "a", text: "new" }])).toMatchObject([
    { id: "a", value: { text: "new" } },
    { id: "b" },
  ]);
});
