import { afterAll, expect, it } from "vitest";

const native = Object.getOwnPropertyDescriptor(Array.prototype, "toSorted")!;

// oxlint-disable-next-line eslint/no-extend-native -- puts back what the test took away
afterAll(() => void Object.defineProperty(Array.prototype, "toSorted", native));

it("sorts a copy where the engine has no toSorted", async () => {
  Reflect.deleteProperty(Array.prototype, "toSorted");
  await import("./install-to-sorted.ts");
  const items = [3, 1, 2];
  expect(items.toSorted((a, b) => a - b)).toEqual([1, 2, 3]);
  expect(items).toEqual([3, 1, 2]);
  expect(Object.keys(items)).toEqual(["0", "1", "2"]);
});
