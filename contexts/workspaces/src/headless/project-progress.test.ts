import { expect, it } from "vitest";

import { calculateProjectProgress } from "./index.ts";

it("counts met outcomes out of the active outcomes", () => {
  expect(
    calculateProjectProgress([
      { metAt: 1, deletedAt: null },
      { metAt: 2, deletedAt: null },
      { metAt: null, deletedAt: null },
      { metAt: null, deletedAt: null },
      { metAt: 3, deletedAt: 4 },
    ]),
  ).toEqual({
    completed: 2,
    total: 4,
    ratio: 0.5,
  });
});

it("returns no ratio without outcomes", () => {
  expect(calculateProjectProgress([])).toEqual({ completed: 0, total: 0, ratio: null });
});
