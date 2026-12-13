import { expect, it } from "vitest";

import { calculateProjectProgress } from "./index.ts";

it("counts completed Tasks out of the Tasks that are not canceled", () => {
  expect(
    calculateProjectProgress(["completed", "started", "completed", "canceled", "backlog"]),
  ).toEqual({
    completed: 2,
    total: 4,
    ratio: 0.5,
  });
});

it.each([{ categories: [] }, { categories: ["canceled"] }])(
  "returns no ratio for $categories",
  ({ categories }) => {
    expect(calculateProjectProgress(categories)).toEqual({ completed: 0, total: 0, ratio: null });
  },
);
